import { useState, useRef, useEffect } from 'react';
import { Mic, Square, Trash2 } from 'lucide-react';
import { request } from './api';
export function encode(samples) {
  const buffer = new ArrayBuffer(44 + samples.length * 2),
    view = new DataView(buffer);
  function text(i, s) {
    [...s].forEach((c, j) => view.setUint8(i + j, c.charCodeAt(0)));
  }
  text(0, 'RIFF');
  view.setUint32(4, buffer.byteLength - 8, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true));
  return new Blob([buffer], { type: 'audio/wav' });
}
export function Playback({ audio, token, id }) {
  const [src, set] = useState(''),
    [error, fail] = useState(false);
  useEffect(() => {
    let url,
      dead = false;
    async function load() {
      const file = audio || (await request(token, 'reports/' + id + '/audio', undefined, 'GET'));
      if (!dead) {
        url = URL.createObjectURL(file);
        set(url);
      }
    }
    load().catch(() => fail(true));
    return () => {
      dead = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [audio, token, id]);
  return error ? <p>Recording unavailable</p> : <audio controls src={src || undefined} />;
}
export function Voice({ audio, setAudio, onBusy }) {
  const ref = useRef({}),
    [sec, set] = useState(null),
    [error, fail] = useState('');
  useEffect(() => {
    const r = ref.current;
    return () => {
      r.dead = true;
      clearInterval(r.timer);
      r.stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  async function start() {
    fail('');
    const r = ref.current;
    onBusy(true);
    set(-1);
    const release = () => {
      clearInterval(r.timer);
      r.stream?.getTracks().forEach((t) => t.stop());
    };
    try {
      r.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (r.dead) return release();
      const recorder = (r.recorder = new MediaRecorder(r.stream));
      const parts = [];
      recorder.ondataavailable = (e) => parts.push(e.data);
      recorder.onstop = async () => {
        release();
        if (r.dead) return;
        set(-1);
        try {
          const ctx = new OfflineAudioContext(1, 400000, 16000);
          const decoded = await ctx.decodeAudioData(await new Blob(parts).arrayBuffer());
          setAudio(encode(decoded.getChannelData(0).subarray(0, 400000)));
        } catch {
          fail('Could not read the recording. Try again or type.');
        } finally {
          set(null);
          onBusy(false);
        }
      };
      recorder.start();
      set(0);
      const begin = Date.now();
      r.timer = setInterval(() => {
        const s = Math.floor((Date.now() - begin) / 1000);
        set(s);
        if (s >= 25 && recorder.state === 'recording') recorder.stop();
      }, 200);
    } catch {
      release();
      set(null);
      onBusy(false);
      fail('Microphone unavailable. Check permission and HTTPS, or type your message.');
    }
  }
  return (
    <>
      {audio ? (
        <>
          <Playback audio={audio} />
          <button type="button" onClick={() => setAudio(null)}>
            <Trash2 />
            Remove recording
          </button>
        </>
      ) : (
        <button
          type="button"
          disabled={sec === -1}
          onClick={() => (sec === null ? start() : ref.current.recorder.stop())}
        >
          {sec === null ? (
            <>
              <Mic />
              Record voice · 25s
            </>
          ) : sec === -1 ? (
            'Preparing…'
          ) : (
            <>
              <Square />
              Stop · {sec}s
            </>
          )}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
