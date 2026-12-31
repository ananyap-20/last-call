import { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Send, Check } from 'lucide-react';
import { Voice } from './voice';
import { values, needs, newReport, pretty, time } from './api';

export function Tabs({ items, value, onChange }) {
  return (
    <div className="tabs">
      {items.map((t, i) => (
        <button key={t} aria-pressed={value === i} onClick={() => onChange(i)}>
          {t}
        </button>
      ))}
    </div>
  );
}
export function Select({ label, options, initial, ...props }) {
  return (
    <label>
      {label}
      <select defaultValue={initial || ''} {...props}>
        <option value="">{props.required ? 'Choose…' : 'Unspecified'}</option>
        {options.map((o) =>
          typeof o === 'string' ? (
            <option key={o} value={o}>
              {pretty(o)}
            </option>
          ) : (
            <option key={o.id} value={o.id}>
              {o.complex ? o.complex + ' · ' : ''}
              {o.name || o.label}
            </option>
          ),
        )}
      </select>
    </label>
  );
}
export function Field({ label, initial, ...props }) {
  return (
    <label>
      {label}
      <input maxLength={120} defaultValue={initial || ''} {...props} />
    </label>
  );
}
export function Card({ children, tone = '' }) {
  return (
    <motion.article
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22 }}
      className={tone}
    >
      {children}
    </motion.article>
  );
}
export function Compose({ data, send, after, assignmentId, caseId }) {
  const [audio, setAudio] = useState(),
    [busy, setBusy] = useState(false),
    [pending, hold] = useState(null);
  const [error, fail] = useState(''),
    [sent, done] = useState(false);
  const form = useRef();
  const intake = data.role === 'intake',
    resident = data.role === 'resident',
    obstacle = data.role === 'team' && !assignmentId;
  const points = intake
    ? data.complexes.flatMap((c) => c.entrances.map((e) => ({ ...e, complex: c.name })))
    : data.accessPoints;
  function example() {
    const el = form.current.elements;
    el.text.value = intake
      ? 'We are stuck in Flat 204, Shanti Residency. Please help us evacuate through the east gate.'
      : resident
        ? 'Ab terrace par hain, paani badh raha hai.'
        : 'East gate par ped gira hai, van nahi aa sakti.';
    if (intake) {
      el.label.value = 'Family 204';
      el.need.value = 'evacuation';
      el.place.value = 'Flat 204';
      el.complex.value = 'Shanti Residency';
    }
    if (!resident) el.accessPointId.value = points.find((p) => p.name === 'East gate')?.id || '';
    el.now.checked = true;
    done(false);
  }
  async function submit(e) {
    e.preventDefault();
    fail('');
    done(false);
    const fields = values(form.current);
    if (!pending && !fields.text && !audio) return fail('Type a message or record a voice note.');
    if (assignmentId) fields.assignmentId = assignmentId;
    if (caseId) fields.caseId = caseId;
    const packet = pending || newReport(fields, audio);
    hold(packet);
    const result = await send('reports', packet);
    if (result === null) return hold(null);
    if (!result) {
      fail('No confirmation received. Retry this report or edit it as a new one.');
      return;
    }
    hold(null);
    form.current.reset();
    setAudio(null);
    done(true);
    after?.(result);
  }
  return (
    <form ref={form} onSubmit={submit}>
      <fieldset disabled={!!pending} onChange={() => done(false)}>
        <label>
          {intake
            ? 'Where are you and what do you need?'
            : obstacle
              ? 'What is blocking the entrance?'
              : 'What has changed?'}
          <textarea
            name="text"
            maxLength={2000}
            rows={3}
            placeholder={
              intake ? 'Include your building, floor and a nearby landmark.' : 'Describe what you saw…'
            }
          />
        </label>
        <div className="row">
          <Voice {...{ audio, setAudio, onBusy: setBusy }} />
          {(intake || resident || obstacle) && (
            <button type="button" className="link" onClick={example}>
              Use example
            </button>
          )}
        </div>
        {intake && <Select name="need" label="Help needed" options={needs} />}
        {(intake || obstacle) && (
          <details open={obstacle}>
            <summary>{intake ? 'Add location and family details' : 'Entrance'}</summary>
            {intake && (
              <>
                <Field name="label" label="Family nickname" />
                <Field name="complex" label="Building" />
                <Field name="place" label="Floor or landmark" />
              </>
            )}
            <Select name="accessPointId" label="Entrance" options={points} />
          </details>
        )}
        <label className="check">
          <input type="checkbox" name="now" />
          I’m seeing this now
        </label>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {pending && (
        <button type="button" onClick={() => hold(null)}>
          Edit as new report
        </button>
      )}
      <button className="primary" disabled={busy}>
        <Send />
        {pending
          ? 'Retry same report'
          : intake
            ? 'Send request'
            : obstacle
              ? 'Report obstacle'
              : 'Send update'}
      </button>
      {sent && <p role="status">Received for review.</p>}
    </form>
  );
}
export function Resident({ data, send }) {
  const c = data.case;
  return (
    <>
      <Card>
        <small>
          {c.label} · {pretty(c.status)}
        </small>
        <h3>{c.confirmed?.place || 'Request received'}</h3>
        {c.confirmed && (
          <p>
            {c.confirmed.condition && c.confirmed.condition + ' · '}Confirmed {time(c.confirmed.confirmedAt)}
          </p>
        )}
        <ol>
          {[
            ['Received', c.received],
            ['Reviewed', c.reviewed],
            ['Crew accepted', c.teamAccepted],
            ['Closed', c.status === 'closed'],
          ].map(([label, yes]) => (
            <li key={label} className={yes ? 'complete' : ''}>
              {yes ? <Check /> : <span />}
              {label}
            </li>
          ))}
        </ol>
        {c.teams.join(', ')}
        <p>Save your private link to return to this request.</p>
      </Card>
      <Compose {...{ data, send }} />
      <details>
        <summary>Messages · {data.messages.length}</summary>
        {data.messages.map((m) => (
          <p key={m.id}>
            {m.text || 'Voice note'}
            <small>
              {time(m.receivedAt)} · {m.status}
            </small>
          </p>
        ))}
      </details>
    </>
  );
}
