import { useState } from 'react';
import { TriangleAlert, CheckCheck, Radio } from 'lucide-react';
import { Card, Compose, Select, Field, Tabs } from './forms';
import { Playback } from './voice';
import { values, needs, modes, pretty, time } from './api';

function WarningFields({ points, p = {} }) {
  return (
    <>
      <Select
        name="accessPointId"
        label="Affected entrance"
        options={points}
        initial={p.accessPointId}
        required
      />
      <div className="pair">
        <Select name="transportMode" label="Travel by" options={modes} initial={p.transportMode} required />
        {p.kind && (
          <Select
            name="accessStatus"
            label="Access"
            options={['blocked', 'clear']}
            initial={p.accessStatus}
            required
          />
        )}
      </div>
      <Field
        name="description"
        label="Public description · omit family details"
        maxLength={300}
        required
        placeholder="Tree across the road"
      />
      {p.kind && <p>A clear report is recorded separately. Clear active alerts under Gates.</p>}
    </>
  );
}
const reasons = {
  time_unknown: 'Time unknown',
  matches_earlier_place: 'This family already left this location',
  older_than_current: 'Older than the current report',
};
function Review({ data, token, r, send }) {
  const [manual, mark] = useState(null);
  const p = r.proposal || {},
    f = r.form || {};
  // Follows the AI suggestion, which arrives later, until the coordinator chooses or edits.
  const [choice, setGate] = useState(null);
  const gate = choice ?? (p.kind === 'access_report' || (!r.caseId && r.sourceRole === 'team'));
  const [id, choose] = useState(r.caseId || '');
  const c = data.cases.find((c) => c.id === id);
  const [base, update] = useState(c?.currentVersion);
  const changed = c && base !== c.currentVersion;
  const path = 'reports/' + r.id;
  function submit(e) {
    e.preventDefault();
    const body = values(e.currentTarget);
    body.decision = 'confirm';
    body.kind = gate ? 'access_report' : base ? 'household_update' : 'new_request';
    if (!gate && c) {
      body.baseVersion = base;
      if (!r.caseId) body.caseId = c.id;
      if (c.status === 'closed') body.reopen = true;
    }
    send(path + '/review', body);
  }
  return (
    <Card>
      <small>
        {r.sourceRole} · Received {time(r.receivedAt)} · Seen {time(r.observedAt)}
      </small>
      <blockquote>{r.text || 'Voice report'}</blockquote>
      {r.hasAudio && <Playback token={token} id={r.id} />}
      {r.transcript && <p>{r.transcript}</p>}
      {r.flags.map((flag) => (
        <p className="warn" key={flag}>
          {reasons[flag]}
        </p>
      ))}
      {manual === false && r.proposal && (
        <button
          onClick={() => {
            mark(null);
            setGate(null);
          }}
        >
          Replace edits with AI suggestion
        </button>
      )}
      <p>
        {r.aiMessage || 'AI · ' + pretty(r.aiStatus)} {p.uncertain && 'Please verify uncertain details.'}
      </p>
      {p.supportingPhrases?.length > 0 && <p>AI found “{p.supportingPhrases.join('”, “')}”</p>}
      {['failed', 'skipped'].includes(r.aiStatus) && (
        <button onClick={() => send(path + '/retry-ai')}>Retry AI</button>
      )}
      {r.form && (
        <details>
          <summary>Sender details</summary>
          {[
            f.label,
            f.need,
            f.place,
            f.complex,
            data.accessPoints.find((a) => a.id === f.accessPointId)?.name,
          ]
            .filter(Boolean)
            .join(' · ')}
        </details>
      )}
      {r.relatedWarningId && (
        <p className="warn">
          Existing warning · {data.warnings.find((w) => w.id === r.relatedWarningId)?.text}
        </p>
      )}
      <Tabs items={['Family', 'Entrance']} value={Number(gate)} onChange={(v) => setGate(!!v)} />
      <form
        onChange={() => {
          mark(manual ?? Boolean(r.proposal));
          setGate(gate);
        }}
        key={String(manual ?? Boolean(r.proposal))}
        onSubmit={submit}
      >
        {gate ? (
          <WarningFields
            points={data.accessPoints}
            p={{ ...p, kind: 'access_report', accessPointId: p.accessPointId || f.accessPointId }}
          />
        ) : (
          <>
            {!r.caseId && (
              <label>
                Link report
                <select
                  value={id}
                  onChange={(e) => {
                    choose(e.target.value);
                    update(data.cases.find((c) => c.id === e.target.value)?.currentVersion);
                  }}
                >
                  <option value="">New family</option>
                  {data.cases.map((c) => (
                    <option value={c.id} key={c.id}>
                      {c.label} · {c.complex} · {c.versions.at(-1)?.place}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {c && (
              <p>
                Current · {c.label} · {c.versions.at(-1)?.place || 'Awaiting review'} · v{c.currentVersion}
              </p>
            )}
            {changed && (
              <button type="button" onClick={() => update(c.currentVersion)}>
                Details changed. Review version {c.currentVersion}
              </button>
            )}
            <div key={id} className="stack">
              {c?.currentVersion > 0 && <p>Leave unchanged fields blank to keep their current values.</p>}
              <div className="pair">
                <Field name="label" label="Family" initial={f.label || c?.label} />
                <Select name="need" label="Need" options={needs} initial={p.need || f.need} />
              </div>
              <Field name="place" label="Current location" initial={p.place || f.place} />
              <Field name="condition" label="Condition" initial={p.condition} maxLength={300} />
              <Field name="complex" label="Building" initial={p.complex || f.complex} />
              <Select
                name="accessPointId"
                label="Entrance"
                initial={p.accessPointId || f.accessPointId}
                options={data.accessPoints}
              />
            </div>
          </>
        )}
        <div className="row">
          <button className="primary" disabled={!gate && changed}>
            {!gate && c?.status === 'closed' ? 'Reopen and confirm' : 'Confirm report'}
          </button>
          <button
            type="button"
            onClick={() => confirm('Reject this report?') && send(path + '/review', { decision: 'reject' })}
          >
            Reject
          </button>
        </div>
      </form>
    </Card>
  );
}
function Household({ data, c, send }) {
  const change = (body) => send('cases/' + c.id, { baseVersion: c.currentVersion, ...body }, 'PATCH');
  const gate = data.accessPoints.find((a) => a.id === c.accessPointId);
  return (
    <Card>
      <small>
        {pretty(c.status)} · v{c.currentVersion}
      </small>
      <h3>{c.label}</h3>
      <p>{[c.versions.at(-1)?.place, c.complex, gate?.name, pretty(c.need)].filter(Boolean).join(' · ')}</p>
      {c.entranceCheck && <p className="warn">Verify the entrance manually.</p>}
      {data.assignments
        .filter((a) => a.caseId === c.id)
        .map((a) => (
          <p key={a.id}>
            {data.teams.find((t) => t.id === a.teamId)?.name} · {pretty(a.status)}{' '}
            {a.caseAckPending && '· Update unseen'} {a.outcome}
          </p>
        ))}
      {c.status !== 'closed' && c.currentVersion > 0 && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send('assignments', { caseId: c.id, ...values(e.currentTarget) });
            }}
          >
            <Select
              label="Assign a crew"
              name="teamId"
              required
              options={data.teams.map((t) => ({ ...t, name: t.name + ' · ' + t.capabilities.join(', ') }))}
            />
            <button>Assign crew</button>
          </form>
          <details>
            <summary>Manage request</summary>
            <form
              key={c.currentVersion}
              onSubmit={(e) => {
                e.preventDefault();
                const fields = values(e.currentTarget);
                change({ ...fields, accessPointId: fields.accessPointId || null, need: fields.need || null });
              }}
            >
              <Select options={needs} name="need" label="Need" initial={c.need} />
              <Field name="complex" label="Building" initial={c.complex} />
              <Select
                options={data.accessPoints}
                name="accessPointId"
                label="Entrance"
                initial={c.accessPointId}
              />
              <button>Save details</button>
            </form>
            <button onClick={() => change({ unreachable: !c.unreachable })}>
              {c.unreachable ? 'Mark reachable' : 'Mark unreachable'}
            </button>
            <button onClick={() => change({ needsMoreHelp: !c.needsMoreHelp })}>
              {c.needsMoreHelp ? 'Remove extra help flag' : 'Needs more help'}
            </button>
            <button onClick={() => confirm('Close this request?') && change({ status: 'closed' })}>
              Close request
            </button>
          </details>
        </>
      )}
      <details>
        <summary>Location history</summary>
        {c.versions.map((v) => (
          <p key={v.version}>
            {['v' + v.version, time(v.confirmedAt), v.place, v.condition].filter(Boolean).join(' · ')}
          </p>
        ))}
      </details>
      <details>
        <summary>Log a phone update</summary>
        <Compose {...{ data, send, caseId: c.id }} />
      </details>
    </Card>
  );
}
function Gates({ data, send }) {
  function submit(path) {
    return async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      if (await send(path, values(form))) form.reset();
    };
  }
  return (
    <>
      {data.warnings.map((w) => (
        <Card key={w.id} tone={w.status === 'cleared' ? '' : 'amber'}>
          <small>
            {pretty(w.status)} · v{w.version}
          </small>
          {w.text}
          {w.recipients.map((a) => (
            <p key={a.assignmentId}>
              {data.teams.find((t) => t.id === a.teamId)?.name} ·{' '}
              {a.acknowledged ? 'Seen' : 'Awaiting acknowledgement'}
            </p>
          ))}
          {w.status !== 'cleared' && (
            <div className="row">
              {['needs_recheck', 'cleared']
                .filter((s) => s !== w.status)
                .map((status) => (
                  <button
                    key={status}
                    onClick={() => send('warnings/' + w.id, { status, baseVersion: w.version }, 'PATCH')}
                  >
                    {status === 'cleared' ? 'Clear warning' : 'Recheck'}
                  </button>
                ))}
            </div>
          )}
        </Card>
      ))}
      <details>
        <summary>Add entrance</summary>
        <form onSubmit={submit('access-points')}>
          <Field name="complex" label="Building" required />
          <Field name="name" label="Entrance name" required />
          <button>Add entrance</button>
        </form>
      </details>
      <h3>Warn crews</h3>
      <form onSubmit={submit('warnings')}>
        <WarningFields points={data.accessPoints} />
        <button className="primary">Send warning</button>
      </form>
    </>
  );
}
export function Coordinator(props) {
  const { data, send } = props,
    [tab, set] = useState(0);
  const queue = data.reports.filter((r) => r.reviewStatus === 'pending');
  return (
    <>
      <Tabs
        items={['Inbox ' + queue.length, 'Cases ' + data.cases.length, 'Gates']}
        value={tab}
        onChange={set}
      />
      {tab === 0 ? (
        <>
          {!queue.length && (
            <div className="empty">
              <Radio />
              No reports waiting. New requests appear here.
            </div>
          )}
          {queue.map((r) => (
            <Review key={r.id} {...props} r={r} />
          ))}
          <details>
            <summary>Reviewed reports</summary>
            {data.reports
              .filter((r) => r.reviewStatus !== 'pending')
              .map((r) => (
                <p key={r.id}>
                  {r.text || r.transcript || 'Voice note'} · {r.reviewStatus}
                </p>
              ))}
          </details>
        </>
      ) : tab === 1 ? (
        data.cases.map((c) => <Household key={c.id} {...{ data, c, send }} />)
      ) : (
        <Gates {...{ data, send }} />
      )}
    </>
  );
}
function Assignment({ a, data, send }) {
  const c = a.case;
  const update = (status, outcome) =>
    send('assignments/' + a.id, { status, outcome, caseVersion: c.version }, 'PATCH');
  function ack(itemType, item) {
    return (
      <button
        onClick={() => send('acks', { assignmentId: a.id, itemType, itemId: item.id, version: item.version })}
      >
        <CheckCheck />
        Acknowledge {itemType === 'case' ? 'update' : 'warning'}
      </button>
    );
  }
  return (
    <Card>
      <small>
        {pretty(a.status)} · {c.label} · v{c.version}
      </small>
      <h3>{c.place || 'Location pending'}</h3>
      <p>
        {c.complex} · {c.entrance || 'Entrance unknown'}
      </p>
      <p>
        {[pretty(c.need), c.condition].filter(Boolean).join(' · ')}
      </p>
      {c.unreachable && <p>Family unreachable</p>}
      {c.needsMoreHelp && <p>Extra help requested</p>}
      {c.entranceCheck && <p className="warn">Warning nearby. Check the entrance manually.</p>}
      {c.needsAck && (
        <Card tone="blue">
          <small>Family update</small>
          {c.changes.map((d) => (
            <p key={d.field}>
              {pretty(d.field)} · {d.from || 'Unknown'} → <b>{d.to || 'Unknown'}</b>
            </p>
          ))}
          {ack('case', c)}
        </Card>
      )}
      {a.warnings.map((w) => (
        <Card tone="amber" key={w.id}>
          <small>
            <TriangleAlert /> {pretty(w.status)} · {time(w.observedAt)}
          </small>
          {w.text}
          {w.needsAck ? ack('warning', w) : <small>Seen</small>}
        </Card>
      ))}
      {a.status === 'on_site' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            update('done', values(e.currentTarget).outcome);
          }}
        >
          <Field name="outcome" required label="Outcome" maxLength={300} />
          <button className="primary">Complete assignment</button>
        </form>
      ) : (
        <div className="row">
          <button
            className="primary"
            onClick={() => update(a.status === 'assigned' ? 'accepted' : 'on_site')}
          >
            {a.status === 'assigned' ? 'Accept' : 'Arrived on site'}
          </button>
          <button onClick={() => update('declined')}>Decline</button>
        </div>
      )}
      <details>
        <summary>Send a family update</summary>
        <Compose {...{ data, send, assignmentId: a.id }} />
      </details>
    </Card>
  );
}
export function Team({ data, send }) {
  return (
    <>
      <small>
        {data.team.name} · {data.team.capabilities.join(' / ')}
      </small>
      <details>
        <summary>Report a blocked entrance</summary>
        <Compose {...{ data, send }} />
      </details>
      {!data.assignments.length && (
        <div className="empty">
          <CheckCheck />
          No active assignments. You can still report a blocked gate.
        </div>
      )}
      {data.assignments.map((a) => (
        <Assignment key={a.id} {...{ a, data, send }} />
      ))}
    </>
  );
}
