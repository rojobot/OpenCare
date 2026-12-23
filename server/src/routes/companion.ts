import { Router, Response } from 'express';
import { query } from '../db';
import { JOURNAL_WRITER_ROLES } from '../middleware/circle';
import { kioskOrMember, allowDeviceOr, kioskSender, KioskRequest } from '../middleware/kioskDevice';
import { aiComplete, AiError, loadAiSettingsRow, decryptStoredApiKey, type AiSettings } from '../services/ai';
import {
    COMPANION_SCHEMA,
    buildCompanionPrompt,
    buildCompanionUser,
    validateCompanionReply,
    sanitizeCompanionMessages,
    companionFallback,
    type CompanionStorySection,
} from '../services/ai/companion';
import { loadTodaySnapshot } from '../lib/todaySnapshot';
import {
    detectIntent,
    hasDistressSignal,
    answerIntent,
    doctorQuestion,
    hasPaid,
    wantsDoctorQuestions,
    buildTodayFacts,
    capabilitiesReply,
    distressHint,
    type CompanionIntent,
} from '../lib/companionAnswers';
import { addResidentQuestion, residentQuestions } from '../lib/doctorVisits';
import { createNotification } from '../lib/notifications';
import { rexTurn } from '../lib/rex';
import { checkReply } from '../lib/rexWords';
import { broadcastToCircle } from '../lib/broadcaster';
import { isGerman, langFromRequest, pick, pickLang, type Lang } from '../lib/i18n';
import logger from '../lib/logger';

// "Demandez-moi" : le compagnon du mode Kiosk. Les questions pratiques
// (medicaments a prendre, qui vient, rendez-vous, date, qui appeler) sont
// repondues depuis les donnees du cercle, sans IA et sans invention ; la
// conversation libre passe par l'IA du cercle quand elle est configuree, avec
// les memes faits du jour dans son prompt. Pas de stockage de la conversation :
// l'historique vit cote client et n'est persiste QUE si une detresse est
// detectee (escalade journal + notification).
const router = Router();
// Un appareil patient appaire (tablette, telephone) est accepte comme un membre.
router.use(kioskOrMember());

type ReplySource = 'facts' | 'ai' | 'fallback';

// Notification d'escalade VOLONTAIREMENT generique: le detail (flag_reason)
// vient du modele et pourrait etre manipule par la conversation, on ne le pousse
// donc pas tel quel aux familles; il reste consultable dans l'entree de journal.
function buildAlertTexts(name: string, language: Lang): { title: string; message: string } {
    const who = name || pick(language, { fr: 'Votre proche', en: 'Your loved one', es: 'Su familiar', de: "Die betreute Person" });
    if (language === 'es') {
        return {
            title: `💬 ${who} puede necesitar atención`,
            message: 'Ha surgido una señal durante una conversación en el modo Kiosco. Pregunte cómo se encuentra.',
        };
    }
    if (isGerman(language)) {
        return {
            title: `💬 Bitte nach ${who} schauen`,
            message: "Bei einem Gespräch am Kiosk wurde ein Hinweis auf möglichen Unterstützungsbedarf erkannt. Bitte erkundigen Sie sich, wie es der betreuten Person geht.",
        };
    }
    if (language === 'en') {
        return {
            title: `💬 ${who} may need attention`,
            message: 'Something came up during a conversation on the kiosk. Please check in.',
        };
    }
    return {
        title: `💬 ${who} a peut-être besoin d'attention`,
        message: 'Un signal est apparu pendant une conversation sur le kiosk. Pensez à prendre des nouvelles.',
    };
}

async function noteScam(circleId: string, name: string, language: Lang): Promise<void> {
    await query(
        `INSERT INTO journal_entries (circle_id, author_name, type, content, data) VALUES ($1, $2, 'note', $3, $4)`,
        [circleId, name, pick(language, {
            fr: "A parlé d'une demande d'argent ou de mots de passe. Le conseil donné : ne rien payer, en parler à la famille.",
            en: 'Mentioned being asked for money or passwords. Advice given: pay nothing, talk to family.',
            es: 'Ha hablado de una petición de dinero o contraseñas. Consejo dado: no pagar nada y hablar con la familia.',
            de: 'Hat eine Bitte um Geld oder Passwörter erwähnt. Rat: nichts bezahlen, mit der Familie sprechen.',
        }), JSON.stringify({ source: 'companion', topic: 'scam' })]
    );
    await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'created' });
}

async function escalate(circleId: string, recipientFirstName: string, flagReason: string, language: Lang): Promise<void> {
    const { rows: memberRows } = await query(
        `SELECT cm.user_id, COALESCE(u.language, 'fr') AS language
         FROM circle_members cm
         JOIN users u ON u.id = cm.user_id
         WHERE cm.circle_id = $1 AND cm.role IN ('admin', 'family')`,
        [circleId]
    );

    const entryResult = await query(
        `INSERT INTO journal_entries (circle_id, author_name, type, content, data)
         VALUES ($1, $2, 'incident', $3, $4)
         RETURNING id`,
        [
            circleId,
            // Auteur = "Compagnon": l'entree est generee par le compagnon, pas
            // ecrite par le proche; ne pas signer de son prenom (provenance honnete).
            'Compagnon',
            // Langue de l'ecran, comme les entrees de visite (lib/visits).
            flagReason
                ? pick(language, {
                    fr: `Signal pendant une conversation : ${flagReason}`,
                    en: `Signal during a conversation: ${flagReason}`,
                    es: `Señal durante una conversación: ${flagReason}`,
                    de: `Signal während eines Gesprächs: ${flagReason}`,
                })
                : pick(language, {
                    fr: 'Signal pendant une conversation sur le kiosk',
                    en: 'Signal during a conversation on the kiosk',
                    es: 'Señal durante una conversación en el modo Kiosco',
                    de: "Signal während eines Gesprächs über den Kiosk",
                }),
            JSON.stringify({ source: 'companion', flag_reason: flagReason }),
        ]
    );
    const entryId = entryResult.rows[0]?.id as string | undefined;

    await Promise.all(
        (memberRows as Array<{ user_id: string; language: string | null }>).map((member) => {
            const { title, message } = buildAlertTexts(recipientFirstName, pickLang(member.language));
            return createNotification({
                userId: member.user_id,
                circleId,
                title,
                message,
                type: 'companion_alert',
                relatedId: entryId ?? null,
                url: '/journal',
                tag: `companion-${circleId}`,
            });
        })
    );

    await broadcastToCircle(circleId, { type: 'update', entity: 'journal', action: 'created' });
    logger.info('companion.flagged', { circleId, recipients: (memberRows as unknown[]).length });
}

// POST /api/companion/message : { messages: [{role, content}] }
//   -> { reply, flagged, source: 'facts' | 'ai' | 'fallback', intent }
// allowDeviceOr(journal writers): l'escalade ecrit une entree de journal
// (incident), donc meme classe d'action que /api/voice/transcribe; les viewer
// (lecture seule) sont exclus, conformement a la matrice de permissions.
router.post('/message', allowDeviceOr(...JOURNAL_WRITER_ROLES), async (req: KioskRequest, res: Response) => {
    try {
        if (Array.isArray(req.body?.messages) && req.body.messages.length > 200) {
            return res.status(400).json({ success: false, error: 'too many messages' });
        }
        const messages = sanitizeCompanionMessages(req.body?.messages);
        if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
            return res.status(400).json({ success: false, error: 'messages must end with a user turn' });
        }
        const circleId = req.circleId!;
        const now = new Date();
        // Langue de l'ecran (Accept-Language envoye par le client), puis celle du
        // compte pour un membre, francais sinon.
        const language = langFromRequest(req);

        const [snapshot, storyResult, row] = await Promise.all([
            loadTodaySnapshot(circleId, now),
            query('SELECT sections FROM recipient_stories WHERE circle_id = $1', [circleId]),
            loadAiSettingsRow(circleId),
        ]);
        const recipientFirstName = snapshot.recipient?.first_name?.trim() || '';
        const facts = { ...snapshot, recipientFirstName };

        const lastUser = messages[messages.length - 1].content;
        // Rex's actions and the calls for help come first: fixed rules, no AI (lib/rex).
        // A sentence about money or passwords is answered before any of them.
        if (detectIntent(lastUser) !== 'scam') {
            const rex = await rexTurn({
                circleId, now, snapshot, lang: language, text: lastUser,
                screen: req.kioskDevice?.id ?? req.userId ?? '', source: req.kioskDevice?.kind ?? 'kiosk', sender: await kioskSender(req),
                pending: typeof req.body?.pending === 'string' ? req.body.pending : null, voice: req.body?.voice === true,
            });
            if (rex) {
                const { reply: words, ...more } = rex;
                return res.json({ success: true, data: { reply: words, flagged: more.emergency === true, source: 'facts', intent: 'rex', ...more } });
            }
        }
        // Questions kept for the doctor, in the person's own words.
        const toAsk = doctorQuestion(lastUser);
        if (toAsk || wantsDoctorQuestions(lastUser)) {
            if (toAsk) await addResidentQuestion(circleId, recipientFirstName || 'Kiosk', toAsk);
            const list = toAsk ? [] : await residentQuestions(circleId);
            const kept = toAsk
                ? pick(language, { fr: `C'est noté pour le médecin : ${toAsk}.`, en: `I've noted that for the doctor: ${toAsk}.`, es: `Lo he apuntado para el médico: ${toAsk}.`, de: `Ich habe das für die Arztpraxis notiert: ${toAsk}.` })
                : list.length
                    ? pick(language, { fr: `À demander au médecin : ${list.join('. ')}.`, en: `To ask the doctor: ${list.join('. ')}.`, es: `Para preguntar al médico: ${list.join('. ')}.`, de: `Für die Arztpraxis: ${list.join('. ')}.` })
                    : pick(language, { fr: "Il n'y a rien de noté pour le médecin.", en: 'Nothing is noted for the doctor.', es: 'No hay nada apuntado para el médico.', de: 'Es ist nichts für die Arztpraxis notiert.' });
            return res.json({ success: true, data: { reply: kept, flagged: false, source: 'facts', intent: 'appointments' } });
        }
        const intent: CompanionIntent | null = detectIntent(lastUser);
        const distress = hasDistressSignal(lastUser);
        const aiReady = Boolean(row && row.model && row.enabled && row.companion_enabled);

        let reply = '';
        let flagged = false;
        let flagReason = '';
        let source: ReplySource = 'fallback';

        // 1. Question pratique : reponse depuis les donnees, immediate et exacte.
        //    Si un signal de detresse accompagne la question et que l'IA est la,
        //    on la laisse repondre (elle sait escalader avec discernement).
        if (intent && !(distress && aiReady)) {
            reply = answerIntent(intent, facts, language, now);
            source = 'facts';
            if (intent === 'scam') {
                // Family hear at once if money has gone; otherwise it waits for them in the journal.
                const paid = hasPaid(lastUser);
                flagged = paid;
                flagReason = pick(language, { fr: 'a peut-être payé une arnaque', en: 'may have paid a scam', es: 'puede haber pagado una estafa', de: 'hat möglicherweise Betrügern Geld gegeben' });
                if (!paid) await noteScam(circleId, recipientFirstName, language);
            }
            if (intent === 'help') {
                flagged = true;
                flagReason = pick(language, { fr: "demande d'aide", en: 'asked for help', es: 'ha pedido ayuda', de: "bat um Hilfe" });
            } else if (distress) {
                reply += distressHint(language);
            }
        } else if (aiReady && row) {
            // 2. Conversation libre : l'IA du cercle, avec les faits du jour.
            const rawSections = Array.isArray(storyResult.rows[0]?.sections) ? storyResult.rows[0].sections : [];
            const story: CompanionStorySection[] = (rawSections as Array<Record<string, unknown>>)
                .filter((s) => s && typeof s === 'object')
                .map((s) => ({
                    title: typeof s.title === 'string' ? s.title : '',
                    content: typeof s.content === 'string' ? s.content : '',
                }));
            const known = buildTodayFacts(facts, language, now);
            const settings: AiSettings = {
                provider: row.provider,
                base_url: row.base_url,
                api_key: decryptStoredApiKey(row.encrypted_api_key),
                model: row.model,
            };
            try {
                const raw = await aiComplete(settings, {
                    system: buildCompanionPrompt({ recipientFirstName, story, language, today: known }),
                    user: buildCompanionUser(messages, language),
                    jsonSchema: COMPANION_SCHEMA,
                });
                const result = validateCompanionReply(raw, language);
                // The prompt forbids advice and invention; this checks it (lib/rexWords).
                reply = checkReply(result.reply, `${known} ${story.map((s) => `${s.title} ${s.content}`).join(' ')} ${messages.map((m) => m.content).join(' ')}`)
                    ?? pick(language, { fr: "Je ne suis pas sûr. Demandez plutôt à votre famille.", en: "I'm not sure about that. It's best to ask your family.", es: 'No estoy seguro. Es mejor que pregunte a su familia.', de: 'Da bin ich nicht sicher. Fragen Sie am besten Ihre Familie.' });
                flagged = result.flagged;
                flagReason = result.flag_reason;
                source = 'ai';
            } catch (aiError) {
                if (!(aiError instanceof AiError)) throw aiError;
                // Provider injoignable: une phrase calme (200) plutot qu'une erreur
                // brute, pour ne pas derouter la personne agee en mode Kiosk.
                logger.warn('companion.ai_failed', { circleId, code: aiError.code });
                reply = intent ? answerIntent(intent, facts, language, now) : companionFallback(language);
                source = intent ? 'facts' : 'fallback';
            }
        } else {
            // 3. Pas d'IA : on dit ce qu'on sait faire.
            reply = capabilitiesReply(language);
            if (distress) reply += distressHint(language);
        }

        // Escalade en cas de detresse: notification au cercle + trace au journal.
        if (flagged) await escalate(circleId, recipientFirstName, flagReason, language);

        res.json({ success: true, data: { reply, flagged, source, intent } });
    } catch (error) {
        logger.error('companion.message_error', {
            error: error instanceof Error ? error.message : String(error),
        });
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

export default router;
