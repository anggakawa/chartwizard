import type { UpdateStatus } from '../shared/update';

const pad = (n: number) => String(n).padStart(2, '0');

/** The local time of a Unix-millisecond timestamp, as zero-padded HH:MM. */
const localHhMm = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** The one line Settings → Updates shows for the current update state. */
export function updateText(s: UpdateStatus): string {
  const state = s.state;
  switch (state.kind) {
    case 'unsupported': return 'Updates work only in the installed app.';
    case 'idle': return 'Not checked yet.';
    case 'checking': return 'Checking for updates…';
    case 'up-to-date': return `Chartwizard ${s.current} is up to date (checked ${localHhMm(state.checkedAt)}).`;
    case 'downloading': return `Downloading ${state.version}… ${state.percent}%`;
    case 'ready': return `Chartwizard ${state.version} is ready to install.`;
    // The message may already end in a period, so one is dropped before ours is added. The retry note applies only while automatic checks are on.
    case 'error': return `Couldn't get the update: ${state.message.replace(/\.$/, '')}.${s.auto ? ' It tries again later.' : ''}`;
  }
}
