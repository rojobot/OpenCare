import React from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Keyboard, Mic, Phone, Siren, X } from 'lucide-react';
import type { BookPerson, Owner } from '../../lib/dayBook';
import { firstName, u } from './shared';
import type { HelpState } from './useHelp';
import type { RexCall, RexState } from './useRex';

const dial = (phone: string): string => `tel:${phone.replace(/[^\d+*#]/g, '')}`;

const CallButton: React.FC<{ call: RexCall; onClick: () => void }> = ({ call, onClick }) => {
    const { t } = useTranslation('daybook');
    return <a className="db-btn big yes" href={dial(call.phone)} onClick={onClick}><Phone style={u(44)} aria-hidden="true" />{t('daybook:rex.call', { name: firstName(call.name) })}</a>;
};

/** What Rex heard, what he says, and the same choices by touch. */
export const RexPanel: React.FC<{ state: RexState; canCall: boolean; onSay: (text: string, person?: string) => void; onTalk: () => void; onType: () => void; onClose: () => void }> =
    ({ state, canCall, onSay, onTalk, onType, onClose }) => {
        const { t } = useTranslation('daybook');
        const { phase, heard, reply, pending, call, who, ears } = state;
        const listening = phase === 'listening' || (phase === 'answer' && ears === 'open');
        const stopped = phase === 'answer' && ears === 'shut';
        const words = phase === 'answer' ? reply : phase === 'listening' ? t('daybook:rex.go') : t(phase === 'loading' ? 'daybook:rex.loading' : 'daybook:rex.think');
        return (
            <div className="db-veil" role="dialog" aria-modal="true" aria-label={t('daybook:assistant')}>
                <div className="db-moment db-rex" data-tone="calm" data-ears={listening ? 'open' : undefined}>
                    <header>
                        <Mic style={u(46)} aria-hidden="true" />
                        <span role="status">{t(`daybook:rex.${listening ? 'listening' : stopped ? 'stopped' : phase === 'answer' ? 'answer' : 'thinking'}`)}</span>
                        <button type="button" className="db-x" onClick={onClose} aria-label={t('daybook:rex.close')}><X style={u(44)} strokeWidth={3} aria-hidden="true" /></button>
                    </header>
                    <div className="body">
                        {heard && <p className="db-heard"><b>{t('daybook:rex.heard')}</b> {heard}</p>}
                        <h2 className={words.length > 110 ? 'long' : undefined} aria-live="polite">{words}</h2>
                        {who && phase === 'answer' ? (
                            <div className="answers two">
                                {who.map((p, at) => <button key={p.id} type="button" className="db-btn big db-name" data-who={at} onClick={() => onSay(p.name, p.id)}>{p.name}</button>)}
                            </div>
                        ) : pending && phase === 'answer' ? (
                            <div className="answers">
                                <button type="button" className="db-btn big yes" onClick={() => onSay('yes')}><Check style={u(44)} strokeWidth={3} aria-hidden="true" />{t('daybook:rex.yes')}</button>
                                <button type="button" className="db-btn big" onClick={() => onSay('no')}><X style={u(44)} strokeWidth={3} aria-hidden="true" />{t('daybook:rex.no')}</button>
                            </div>
                        ) : (
                            <div className="answers">
                                {call && canCall && phase === 'answer'
                                    ? <CallButton call={call} onClick={onClose} />
                                    : <button type="button" className="db-btn big blue" disabled={phase !== 'answer'} onClick={onTalk}><Mic style={u(44)} aria-hidden="true" />{t(stopped ? 'daybook:rex.touch' : 'daybook:rex.again')}</button>}
                                <button type="button" className="db-btn big" onClick={onType}><Keyboard style={u(44)} aria-hidden="true" />{t('daybook:rex.type')}</button>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        );
    };

const REASONS = ['fell', 'pain', 'breath', 'ill', 'afraid', 'hand'] as const;

/** After a call for help: what was done, what is wrong, and how it stands. It never says that help is coming. */
export const HelpPanel: React.FC<{
    words: string; help: HelpState; people: Owner[]; onWho: (person: Owner) => void; listNames: (names: string[]) => string; canCall: boolean; person: BookPerson | null; onReason: (text: string) => void; onOk: () => void;
}> = ({ words, help, people, onWho, listNames, canCall, person, onReason, onOk }) => {
    const { t } = useTranslation('daybook');
    return (
        <div className="db-veil" role="alertdialog" aria-modal="true" aria-label={words}>
            <div className="db-moment" data-tone="urgent" data-ears={help.listening ? 'open' : undefined}>
                <header>{help.listening ? <Mic style={u(46)} aria-hidden="true" /> : <Siren style={u(46)} aria-hidden="true" />}<span>{t(help.listening ? 'daybook:rex.listening' : 'daybook:rex.helpTitle')}</span></header>
                <div className="body">
                    <h2 className="long">{words}</h2>
                    <div className="db-told" role="status">
                        <p>{help.told ? t('daybook:rex.toldNames', { names: listNames(help.names) }) : t('daybook:rex.telling')}</p>
                        {help.who && <p>{t('daybook:rex.whoIs', { name: help.who })}</p>}
                        {help.reason && <p>{t(help.reasonTold ? 'daybook:rex.reasonSent' : 'daybook:rex.reasonSending', { reason: help.reason })}</p>}
                        {help.told && <p>{help.seenBy === null ? t('daybook:rex.nobodyShort') : help.seenBy ? t('daybook:rex.seen', { name: firstName(help.seenBy) }) : t('daybook:rex.seenBySomebody')}</p>}
                    </div>
                    {people.length > 1 && !help.who && (
                        <div className="db-why db-whose" role="group" aria-label={t('daybook:rex.whoTitle')}>
                            <h3>{t('daybook:rex.whoTitle')}</h3>
                            {people.map((p) => <button key={p.id} type="button" className="db-btn db-name" data-who={p.at} onClick={() => onWho(p)}>{p.name}</button>)}
                        </div>
                    )}
                    {!help.reason && (
                        <div className="db-why" role="group" aria-label={t('daybook:rex.whyTitle')}>
                            <h3>{t('daybook:rex.whyTitle')}</h3>
                            {REASONS.map((id) => <button key={id} type="button" className="db-btn" onClick={() => onReason(t(`daybook:rex.reasons.${id}`))}>{t(`daybook:rex.reasons.${id}`)}</button>)}
                        </div>
                    )}
                    <div className={canCall && person?.phone ? 'answers' : 'answers one'}>
                        {canCall && person?.phone && <CallButton call={{ id: person.id, name: person.name, phone: person.phone }} onClick={() => undefined} />}
                        <button type="button" className="db-btn big" onClick={onOk}>{t('daybook:rex.imOk')}</button>
                    </div>
                </div>
            </div>
        </div>
    );
};
