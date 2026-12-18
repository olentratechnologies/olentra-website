"use client";
import { useEffect, useState } from 'react';
import { useInternship } from './InternshipProvider';
import { civilToday, displayDate, durationLabel, parseDuration, legacyDuration, scheduleMismatch } from '@/lib/intern/schedule.mjs';
import { decisionDeadline, earliestStartDate, formatDeadline, maxOpenDays, normalizeLeadDays } from '@/lib/intern/offer-policy.mjs';
import OfferPolicyReview, { PolicyProfileField } from './OfferPolicyReview';
import { reviewedPolicy } from '@/lib/intern/offer-agreement.mjs';
import { compensationLabel } from '@/lib/intern/internship-policies.mjs';
import styles from './offer-schedule.module.css';

export default function OfferScheduleRevision({ application, offer, admin = false }) {
  const { commands, data, notify }=useInternship();
  const [profile, setProfile] = useState('');
  const [open,setOpen]=useState(false),[startOn,setStart]=useState(''),[reason,setReason]=useState(''),[days,setDays]=useState(7),[override,setOverride]=useState(false),[quantity,setQuantity]=useState(1),[unit,setUnit]=useState('months');
  const [preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[versions,setVersions]=useState([]);
  // A revision that moves the start date must also close the onboarding lead time before it.
  const leadDays=normalizeLeadDays(data.settings?.onboardingLeadDays),today=civilToday(),movesStart=Boolean(startOn)&&startOn!==offer.startOn;
  const earliestStart=earliestStartDate(today,leadDays),longestWindow=movesStart?maxOpenDays(startOn,today,leadDays):30,startTooSoon=movesStart&&startOn<earliestStart;
  useEffect(()=>{let live=true;commands.listOfferVersions(application.id).then(result=>{if(live&&result.ok)setVersions(result.data);});return()=>{live=false;};},[commands,application.id,offer.revision,offer.currentVersion,offer.latestVersion]);
  const pending=offer.pendingRevision, expired=pending?.expiresOn&&Date.parse(pending.expiresOn)<=Date.now();
  // The role's own length, when it has one, is what its offers are checked against.
  const roleSpec=(data.programs||[]).find(program=>program.id===application.programId)?.durationSpec;
  const durationConfig=roleSpec?{durationSpec:roleSpec}:data.settings;
  async function run(task,silent=false){setBusy(true);setError('');try{const result=await task();if(!result.ok){setError(result.error||'Unable to update this offer.');return false;}if(!silent)notify('Offer updated.');return result.data;}catch(e){setError(e.message||'Unable to update this offer.');return false;}finally{setBusy(false);}}
  async function propose(event){event.preventDefault();if(busy)return;
    const input={applicationId:application.id,revising:true,startOn,reason,...(profile?{policyProfile:profile}:{}),expiresInDays:Number(days),...(override?{durationOverride:{quantity:Number(quantity),unit}}:{})};
    if(!preview){const result=await run(()=>commands.previewOffer(input),true);if(result)setPreview(result);return;}
    const result=await run(()=>commands.reviseOffer({...input,...reviewedPolicy(preview,profile),configRevision:preview.configRevision,endOn:preview.endOn}));setPreview(null);if(result)setOpen(false);
  }
  function reset(setter,value){setter(value);setPreview(null);}
  const effectiveDuration=offer.durationLabel||legacyDuration(offer.startOn,offer.endOn);
  return <section id="schedule-revision" style={{scrollMarginTop:90}} className={styles.panel} aria-label="Confirmed internship schedule">
    <h3>{offer.status==='Accepted'?'Confirmed internship schedule':'Offered internship schedule'}</h3>
    <dl className={styles.grid}><div><dt>Duration</dt><dd>{effectiveDuration}</dd></div><div><dt>Start date</dt><dd>{displayDate(offer.startOn)}</dd></div><div><dt>Completion date</dt><dd>{displayDate(offer.endOn)}</dd></div></dl>
    <p>Offer version {offer.currentVersion||1}. Dates include the start and completion day. Onboarding approval does not change your scheduled start date.</p>
    {admin && <OfferPolicyReview offer={offer} />}
    {admin&&scheduleMismatch(offer,durationConfig)&&<p className={styles.warning}>Schedule review required: this offer differs from the current program duration ({durationLabel(durationConfig.durationSpec||durationConfig.duration)}). Existing terms have not been changed.</p>}
    {pending&&<div className={styles.revision}>
      <h4>{expired?'Offer revision deadline passed':'Offer revision awaiting a decision'}</h4>
      <p>The current offer remains effective until the revision is accepted.</p>
      <dl className={styles.grid}><div><dt>Proposed duration</dt><dd>{pending.durationLabel}</dd></div><div><dt>Proposed start</dt><dd>{displayDate(pending.startOn)}</dd></div><div><dt>Proposed completion</dt><dd>{displayDate(pending.endOn)}</dd></div></dl>
      <p><strong>Reason:</strong> {pending.reason}</p><p><strong>Respond by:</strong> {formatDeadline(pending.expiresOn)}</p>
      {pending.policy && pending.policy.digest !== offer.policy?.digest && (
        <p role="status"><strong>Policy terms have changed.</strong> Review the proposed terms below before deciding.</p>
      )}
      {pending.policy && <p><strong>Compensation</strong> {compensationLabel(pending)}</p>}
      <OfferPolicyReview offer={pending} sign={!admin && !expired} busy={busy}>
        {({ ready, policyConsent }) => (
          <div className={styles.actions}>
            {admin ? (
              <button disabled={busy} onClick={() => run(() => commands.decideOfferRevision(application.id, pending.version, 'withdraw'))}>Withdraw revision</button>
            ) : !expired && (
              <>
                <button disabled={busy || !ready} onClick={() => run(() => commands.decideOfferRevision(application.id, pending.version, 'accept', policyConsent))}>
                  {pending.policy ? "Accept revised offer" : "Accept revised dates"}
                </button>
                <button disabled={busy} onClick={() => run(() => commands.decideOfferRevision(application.id, pending.version, 'decline'))}>Keep current offer</button>
              </>
            )}
          </div>
        )}
      </OfferPolicyReview>
    </div>}
    {admin&&['Sent','Accepted'].includes(offer.status)&&(!pending||expired)&&<button disabled={busy} onClick={()=>{setOpen(!open);setProfile('');setStart(offer.startOn||'');setPreview(null);}}>{data.settings.offerPoliciesEnabled ? 'Revise schedule or terms' : 'Revise schedule'}</button>}
    {open&&admin&&<form onSubmit={propose} className={styles.form} inert={busy}>
      {data.settings.offerPoliciesEnabled && <PolicyProfileField revision value={profile} disabled={busy} onChange={value => reset(setProfile, value)} />}
      <label>Revised start date<input type="date" required min={offer.startOn&&offer.startOn<earliestStart?undefined:earliestStart} aria-invalid={startTooSoon||undefined} value={startOn} onChange={e=>reset(setStart,e.target.value)} /></label>
      <label>Reason for revision<textarea required minLength={3} maxLength={2000} value={reason} onChange={e=>reset(setReason,e.target.value)} /></label>
      <label>Decision window (days)<input type="number" min="1" max={Math.max(1,longestWindow)} value={days} onChange={e=>reset(setDays,e.target.value)} /></label>
      <p role={startTooSoon||Number(days)>longestWindow?'alert':undefined}>{startTooSoon?`This start date is too soon. A revised start must leave ${leadDays} days after the decision deadline, so choose ${displayDate(earliestStart)} or later.`:Number(days)>longestWindow?`For this start date the decision window can be at most ${longestWindow} ${longestWindow===1?'day':'days'}.`:`The student must respond by ${formatDeadline(decisionDeadline(new Date().toISOString(),Number(days)||1))}.`}</p>
      <label><input type="checkbox" checked={override} onChange={e=>reset(setOverride,e.target.checked)} />Use a duration exception for this student</label>
      {override&&<div className={styles.actions}><input aria-label="Exception duration quantity" type="number" min="1" step="1" value={quantity} onChange={e=>reset(setQuantity,e.target.value)} /><select aria-label="Exception duration unit" value={unit} onChange={e=>reset(setUnit,e.target.value)}><option value="months">Calendar months</option><option value="weeks">Weeks</option><option value="days">Days</option></select></div>}
      {!override&&<p>Uses current program duration: {durationLabel(parseDuration(roleSpec||data.settings.durationSpec||data.settings.duration))}.</p>}
      {preview&&<p role="status"><strong>Review proposed schedule:</strong> {preview.durationLabel}, {displayDate(preview.startOn)} to {displayDate(preview.endOn)}. Compensation: {compensationLabel({ ...offer, payType: preview.payType })}. The student must accept a revision to an accepted offer.</p>}
      <OfferPolicyReview offer={preview} />
      <button disabled={busy} type="submit">{busy?'Preparing…':preview?'Confirm and send revision':'Review revised schedule'}</button>
    </form>}
    {error&&<p role="alert" className={styles.warning}>{error}</p>}
    {versions.length>0&&<details><summary>Offer and decision history ({versions.length} versions)</summary><ul>{versions.map(v=><li key={v.version}><strong>Version {v.version}{Number(offer.currentVersion||1)===v.version?' · Current':''}</strong> — {v.durationLabel||legacyDuration(v.startOn,v.endOn)} · {displayDate(v.startOn)} to {displayDate(v.endOn)} · {v.decision|| (v.version===pending?.version?expired?'Expired':'Awaiting decision':v.version<Number(offer.latestVersion||1)?'Superseded':v.status)}{v.reason&&<p>Reason: {v.reason}</p>}
      {v.policy && <details><summary>Review policies v{v.policy.version}{v.policyAcceptance ? " · Confirmed" : ""}</summary><OfferPolicyReview offer={v} /></details>}
    </li>)}</ul></details>}
  </section>;
}
