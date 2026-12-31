import { createRoot } from 'react-dom/client';
import { useEffect, useState, useRef } from 'react';
import { MotionConfig, motion, AnimatePresence } from 'framer-motion';
import {
  RadioTower,
  RotateCcw,
  QrCode,
  X,
  Copy,
  ArrowRight,
  ArrowLeft,
  BookOpen,
  House,
  Headphones,
  LifeBuoy,
} from 'lucide-react';
import QR from 'qrcode-terminal/vendor/QRCode';
import { request } from './api';
import { Tabs, Compose, Resident } from './forms';
import { Coordinator, Team } from './operations';
import sampleRoom from '../docs/samples/create-room.json';
import intake from '../docs/samples/sync-intake.json';
import resident from '../docs/samples/sync-resident.json';
import coordinator from '../docs/samples/sync-coordinator.json';
import team from '../docs/samples/sync-team.json';

const preview = location.protocol === 'file:';
const samples = { intake, resident, coordinator, team };
const names = {
  intake: 'Ask for help',
  resident: 'Your request',
  coordinator: 'Dispatch desk',
  team: 'In the field',
};
const icons = { intake: House, resident: House, coordinator: Headphones, team: LifeBuoy };
const roles = ['Resident', 'Coordinator', 'Responder'];
// Kept per browser tab: a refresh returns to the same room, a new tab opens a new one.
const saved = {
  read() {
    try {
      return JSON.parse(sessionStorage.getItem('last-call-room'));
    } catch {
      return null;
    }
  },
  write(value) {
    try {
      if (value) sessionStorage.setItem('last-call-room', JSON.stringify(value));
      else sessionStorage.removeItem('last-call-room');
    } catch {
      // Storage can be blocked. The room still works until the page is closed.
    }
  },
};
const steps = [
  [0, 'Ask for help', 'Choose Use example, then send the request from Flat 204.'],
  [1, 'Check the request', 'Confirm Flat 204 and East gate. Open Cases and assign Family 204 to Team A.'],
  [
    2,
    'Accept the assignment',
    'As Team A, accept the request. Then switch to Resident and send the terrace example.',
  ],
  [
    1,
    'Check the new location',
    'In Inbox, confirm Terrace as the location. Check that only Team A gets the family update.',
  ],
  [
    2,
    'Report the fallen tree',
    'Open Report a blocked entrance. Send the example. In Inbox, confirm East gate, van, blocked and a public description.',
  ],
  [
    2,
    'Compare the crews',
    'Switch between Teams A, B and C. A and B share the east gate warning. Team C uses the west gate.',
  ],
];
function Share({ token, close }) {
  const ref = useRef(),
    [state, set] = useState('Copy private link');
  const url = location.href.split('#')[0] + '#' + token;
  const qr = new QR(-1, 1);
  qr.addData(url);
  qr.make();
  const size = qr.getModuleCount() + 8;
  useEffect(() => {
    ref.current.showModal();
  }, []);
  return (
    <dialog ref={ref} onClose={close} aria-label="Private role link">
      <div className="row">
        <h3>Private link</h3>
        <button aria-label="Close" onClick={() => ref.current.close()}>
          <X />
        </button>
      </div>
      <p>Anyone with this link can act in this role. Share only with a trusted tester.</p>
      {['localhost', '127.0.0.1'].includes(location.hostname) && (
        <p className="warn">Local address. This link works on this computer only.</p>
      )}
      <svg className="qr" viewBox={'0 0 ' + size + ' ' + size} shapeRendering="crispEdges">
        {qr.modules.flatMap((row, y) =>
          row.map((v, x) => (v ? <rect key={x + '-' + y} x={x + 4} y={y + 4} width="1" height="1" /> : null)),
        )}
      </svg>
      <input aria-label="Role URL" readOnly value={url} onFocus={(e) => e.target.select()} />
      <button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            set('Copied');
          } catch {
            set('Select the link above to copy');
          }
        }}
      >
        <Copy />
        {state}
      </button>
    </dialog>
  );
}
function Panel({ token, role, onResident, controls, hidden, onNotice, onExpired }) {
  const [data, set] = useState(preview ? samples[role] : null),
    [syncError, stale] = useState(''),
    [error, fail] = useState(''),
    [busy, lock] = useState(false),
    [share, show] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (preview) return;
    let timer,
      dead = false,
      denied = 0,
      etag;
    async function poll() {
      try {
        const result = await request(token, 'sync', undefined, 'GET', etag);
        if (dead) return;
        if (result) {
          set(result.data);
          onNotice?.(result.data.notice);
          etag = result.etag;
        }
        stale('');
        denied = 0;
      } catch (e) {
        if (dead) return;
        // Ask again before giving up on a room: a restarting server can refuse once.
        if (e.status === 401 && ++denied > 2) {
          set(null);
          stale('Private link expired. Open a new room from Home.');
          onExpired?.();
          return;
        }
        stale('Connection lost. Details may be outdated. Reconnecting…');
      }
      if (!dead) timer = setTimeout(poll, 1000);
    }
    poll();
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [token, revision]);
  async function send(path, body, method) {
    if (preview) {
      fail('File preview only. Open the server version to submit reports and sync crews.');
      return;
    }
    lock(true);
    fail('');
    try {
      return await request(token, path, body, method);
    } catch (e) {
      fail(e.status ? e.message : 'No confirmation. Check your connection and retry.');
      // null: the server refused it, so sending the same thing again will not help.
      if (e.status && e.status !== 429 && (e.status < 500 || e.status === 503)) return null;
    } finally {
      lock(false);
      refresh((n) => n + 1);
    }
  }
  const current = data?.role || role,
    Icon = icons[current] || RadioTower;
  return (
    <section className={hidden ? 'inactive' : ''}>
      <div className={'banner ' + current}>
        <div className="row">
          <small>
            <Icon />
            {current === 'team' ? 'Responder' : current === 'intake' ? 'Resident' : current}
          </small>
          {!preview && (
            <button title="Private link" onClick={() => show(true)}>
              <QrCode /> Link
            </button>
          )}
        </div>
        <h2>{names[current] || 'Opening…'}</h2>
      </div>
      <div className="body">
        {controls}
        {syncError && <p role="alert">{syncError}</p>}
        {error && (
          <button className="error" role="alert" onClick={() => fail('')}>
            {error}
            <X />
          </button>
        )}
        {data ? (
          <>
            {!onNotice && <p className="notice">{data.notice}</p>}
            <fieldset disabled={busy} aria-busy={busy}>
              {current === 'intake' ? (
                <Compose {...{ data, send, after: (r) => onResident(r.residentToken) }} />
              ) : current === 'resident' ? (
                <Resident {...{ data, send }} />
              ) : current === 'coordinator' ? (
                <Coordinator {...{ data, send, token }} />
              ) : (
                <Team {...{ data, send }} />
              )}
            </fieldset>
          </>
        ) : (
          !syncError && 'Connecting…'
        )}
      </div>
      {share && <Share token={token} close={() => show(false)} />}
    </section>
  );
}
function Workspace({ room, savedFamily }) {
  const tokens = room.tokens;
  const [notice, onNotice] = useState(intake.notice);
  const [family, setFamily] = useState(savedFamily || null),
    [index, crew] = useState(0),
    [tab, set] = useState(0),
    [step, go] = useState(null),
    [reset, key] = useState(0),
    [error, fail] = useState('');
  function track(token) {
    setFamily(token);
    if (!preview) saved.write({ room, family: token });
  }
  function guide(n) {
    go(n);
    if (n != null) set(steps[n][0]);
  }
  async function clear() {
    if (!confirm('Clear the entire room and invalidate all family links?')) return;
    try {
      await request(tokens.coordinator, 'rooms/reset');
      key((n) => n + 1);
      track(null);
      crew(0);
      guide(0);
      fail('');
    } catch (e) {
      fail(e.message);
    }
  }
  return (
    <>
      <div className="heading">
        <div>
          <small>{preview ? 'File preview · sample records' : 'Private demo · 48 hours'}</small>
          <h1>
            Response <i>room</i>
          </h1>
        </div>
        <div className="row">
          <button onClick={() => guide(step === null ? 0 : null)}>
            <BookOpen />
            {step === null ? 'Walkthrough' : 'End guide'}
          </button>
          {!preview && (
            <button onClick={clear}>
              <RotateCcw />
              Reset
            </button>
          )}
        </div>
      </div>
      {preview && <p className="preview">Preview only. Start the server to send reports and sync crews.</p>}
      {error && <p role="alert">{error}</p>}
      <AnimatePresence mode="wait">
        {step !== null && (
          <motion.aside
            key={step}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
          >
            <div>
              <b>
                {step + 1} / 6　{steps[step][1]}
              </b>
              <p>{steps[step][2]}</p>
            </div>
            <div className="row">
              <button disabled={!step} aria-label="Previous instruction" onClick={() => guide(step - 1)}>
                <ArrowLeft />
              </button>
              <button onClick={() => guide(step === 5 ? null : step + 1)}>
                {step === 5 ? 'Finish' : 'Next'}
                <ArrowRight />
              </button>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>
      <p className="safety">{notice}</p>
      <div className="mobile">
        <Tabs items={roles} value={tab} onChange={set} />
      </div>
      <div className="grid" key={reset}>
        <Panel
          key={family || 'intake'}
          role={family ? 'resident' : 'intake'}
          token={family || tokens.intake}
          onResident={track}
          onNotice={onNotice}
          onExpired={() => {
            // If the whole room has expired, do not save it again.
            if (saved.read()) track(null);
            else setFamily(null);
          }}
          hidden={tab !== 0}
          controls={
            preview ? (
              <Tabs
                items={['Request', 'Tracking']}
                value={family ? 1 : 0}
                onChange={(v) => track(v ? 'sample' : null)}
              />
            ) : (
              family && (
                <button
                  onClick={() => {
                    if (confirm('Save your private link first. Start a new request?')) track(null);
                  }}
                >
                  New request
                </button>
              )
            )
          }
        />
        <Panel
          role="coordinator"
          token={tokens.coordinator}
          onNotice={onNotice}
          onExpired={() => saved.write(null)}
          hidden={tab !== 1}
        />
        <Panel
          key={index}
          role="team"
          token={tokens.teams[index].token}
          onNotice={onNotice}
          hidden={tab !== 2}
          controls={
            !preview && <Tabs items={tokens.teams.map((t) => t.name)} value={index} onChange={crew} />
          }
        />
      </div>
    </>
  );
}
function App() {
  const [token, enter] = useState(preview ? '' : location.hash.slice(1)),
    [restored] = useState(preview || token ? null : saved.read()),
    [room, set] = useState(preview ? sampleRoom : restored?.room || null),
    [error, fail] = useState('');
  useEffect(() => {
    const reload = () => location.reload();
    addEventListener('hashchange', reload);
    return () => removeEventListener('hashchange', reload);
  }, []);
  useEffect(() => {
    if (preview || token || room) return;
    request(null, 'rooms')
      .then((created) => {
        saved.write({ room: created });
        set(created);
      })
      .catch((e) =>
        fail(e.status ? e.message : 'Could not open a demo room. Check the Last Call server and reload.'),
      );
  }, [token, room]);
  return (
    <MotionConfig reducedMotion="user">
      <header>
        <a href="index.html">
          <RadioTower /> Last Call
        </a>
        <a href="index.html">Home</a>
      </header>
      {token ? (
        <div className="solo">
          <Panel
            key={token}
            token={token}
            onResident={(t) => {
              history.replaceState(null, '', '#' + t);
              enter(t);
            }}
          />
        </div>
      ) : room ? (
        <Workspace room={room} savedFamily={restored?.family} />
      ) : (
        <p>{error || 'Creating your private room…'}</p>
      )}
    </MotionConfig>
  );
}
createRoot(document.querySelector('#room')).render(<App />);
