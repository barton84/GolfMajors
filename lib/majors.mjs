// What counts as a major.
//
// Four tournaments are majors by name. Everything else, The Players and one-off events included,
// is a regular event. That is only the default though: a tournament carries its own flag, because
// a group can decide that one particular year counted and later ones do not.
export const MAJOR_TITLES = ['The Masters', 'PGA Championship', 'U.S. Open', 'The Open'];

// The same tournament is spelled several ways across five years of spreadsheets.
const ALIASES = {
  'the masters': 'The Masters', masters: 'The Masters',
  'pga championship': 'PGA Championship', pga: 'PGA Championship', 'the pga championship': 'PGA Championship',
  'u.s. open': 'U.S. Open', 'us open': 'U.S. Open', 'the u.s. open': 'U.S. Open', 'the us open': 'U.S. Open',
  'the open': 'The Open', 'the open championship': 'The Open', 'open championship': 'The Open',
  'the players': 'The Players', players: 'The Players', 'the players championship': 'The Players',
};
export const majorName = (m) => ALIASES[String(m ?? '').trim().toLowerCase()] || String(m ?? '').trim();
// Null for anything that is not one of the tournaments the group plays every year.
export const knownTournament = (m) => ALIASES[String(m ?? '').trim().toLowerCase()] || null;
export const isMajorName = (m) => MAJOR_TITLES.includes(majorName(m));

// A tournament that has been told what it is says so; one that has not falls back to its name,
// which is what makes every tournament from before this existed come out right.
export const isMajorDraft = (d) => (typeof d?.isMajor === 'boolean' ? d.isMajor : isMajorName(d?.major));

// Majors first and in the order they are played, then everything else alphabetically.
export function byMajorOrder(a, b) {
  const i = MAJOR_TITLES.indexOf(majorName(a));
  const j = MAJOR_TITLES.indexOf(majorName(b));
  return (i < 0 ? 99 : i) - (j < 0 ? 99 : j) || String(a).localeCompare(String(b));
}
