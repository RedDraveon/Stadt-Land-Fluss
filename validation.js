// Kostenlose Antwortprüfung ohne API-Key (Ersatz/Fallback für die KI-Prüfung).
// - "Land": Abgleich gegen eine feste Liste bekannter Staatsnamen.
// - "Stadt" / "Fluss": Abfrage bei Wikidata (öffentlich, kostenlos, kein Key nötig).
// - Alle anderen (frei erstellten) Kategorien: die Antwort muss zumindest ein
//   echtes, existierendes Wort sein (Wikipedia-Artikel vorhanden).

const COUNTRIES_DE = [
  'afghanistan', 'ägypten', 'albanien', 'algerien', 'andorra', 'angola',
  'antigua und barbuda', 'äquatorialguinea', 'argentinien', 'armenien',
  'aserbaidschan', 'äthiopien', 'australien', 'bahamas', 'bahrain',
  'bangladesch', 'barbados', 'belgien', 'belize', 'benin', 'bhutan',
  'bolivien', 'bosnien und herzegowina', 'botsuana', 'brasilien', 'brunei',
  'bulgarien', 'burkina faso', 'burundi', 'chile', 'china', 'costa rica',
  'dänemark', 'deutschland', 'dominica', 'dominikanische republik',
  'dschibuti', 'ecuador', 'el salvador', 'elfenbeinküste', 'eritrea',
  'estland', 'eswatini', 'fidschi', 'finnland', 'frankreich', 'gabun',
  'gambia', 'georgien', 'ghana', 'grenada', 'griechenland', 'guatemala',
  'guinea', 'guinea-bissau', 'guyana', 'haiti', 'honduras', 'indien',
  'indonesien', 'irak', 'iran', 'irland', 'island', 'israel', 'italien',
  'jamaika', 'japan', 'jemen', 'jordanien', 'kambodscha', 'kamerun',
  'kanada', 'kap verde', 'kasachstan', 'katar', 'kenia', 'kirgisistan',
  'kiribati', 'kolumbien', 'komoren', 'kongo', 'kosovo', 'kroatien',
  'kuba', 'kuwait', 'laos', 'lesotho', 'lettland', 'libanon', 'liberia',
  'libyen', 'liechtenstein', 'litauen', 'luxemburg', 'madagaskar',
  'malawi', 'malaysia', 'malediven', 'mali', 'malta', 'marokko',
  'marshallinseln', 'mauretanien', 'mauritius', 'mexiko', 'mikronesien',
  'moldau', 'monaco', 'mongolei', 'montenegro', 'mosambik', 'myanmar',
  'namibia', 'nauru', 'nepal', 'neuseeland', 'nicaragua', 'niederlande',
  'niger', 'nigeria', 'nordkorea', 'nordmazedonien', 'norwegen', 'oman',
  'österreich', 'osttimor', 'pakistan', 'palau', 'panama',
  'papua-neuguinea', 'paraguay', 'peru', 'philippinen', 'polen',
  'portugal', 'ruanda', 'rumänien', 'russland', 'salomonen', 'sambia',
  'samoa', 'san marino', 'são tomé und príncipe', 'saudi-arabien',
  'schweden', 'schweiz', 'senegal', 'serbien', 'seychellen',
  'sierra leone', 'simbabwe', 'singapur', 'slowakei', 'slowenien',
  'somalia', 'spanien', 'sri lanka', 'st. kitts und nevis', 'st. lucia',
  'st. vincent und die grenadinen', 'südafrika', 'sudan', 'südkorea',
  'südsudan', 'suriname', 'syrien', 'tadschikistan', 'taiwan',
  'tansania', 'thailand', 'togo', 'tonga', 'trinidad und tobago',
  'tschad', 'tschechien', 'tunesien', 'türkei', 'turkmenistan', 'tuvalu',
  'uganda', 'ukraine', 'ungarn', 'uruguay', 'usa', 'vereinigte staaten',
  'vereinigtes königreich', 'großbritannien', 'england', 'schottland',
  'wales', 'usbekistan', 'vanuatu', 'vatikanstadt', 'venezuela',
  'vereinigte arabische emirate', 'vietnam', 'weißrussland', 'belarus',
  'zentralafrikanische republik', 'zypern'
];

function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .trim()
    .replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9 .-]/g, '');
}

const COUNTRIES_NORMALIZED = new Set(COUNTRIES_DE.map(normalize));

function isKnownCountry(answer) {
  return COUNTRIES_NORMALIZED.has(normalize(answer));
}

const CITY_KEYWORDS = [
  'stadt', 'gemeinde', 'ort in', 'ort im', 'dorf', 'siedlung',
  'hauptstadt', 'kleinstadt', 'großstadt', 'metropole', 'kreisstadt',
  'landeshauptstadt', 'ortsteil', 'marktgemeinde'
];
const RIVER_KEYWORDS = ['fluss', 'strom', 'bach', 'zufluss', 'gewässer'];

// Fast text-index search (not a slow graph query) - typically responds in well under a second.
async function wikidataSearchCheck(term, keywords) {
  const url = 'https://www.wikidata.org/w/api.php?action=wbsearchentities'
    + `&search=${encodeURIComponent(term.trim())}&language=de&uselang=de&format=json&limit=5&props=description`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'StadtLandFluss-Party-Game/1.0 (educational hobby project)' },
    signal: AbortSignal.timeout(4000)
  });
  if (!res.ok) throw new Error('Wikidata HTTP ' + res.status);
  const data = await res.json();
  const normTerm = normalize(term);
  return (data.search || []).some(item => {
    if (normalize(item.label || '') !== normTerm) return false;
    const desc = (item.description || '').toLowerCase();
    return keywords.some(k => desc.includes(k));
  });
}

function plausibilityHeuristic(answer) {
  return answer.trim().length >= 2;
}

// For freeform/custom categories: at least require that the answer is a real,
// recognized word or name (a German Wikipedia article/redirect exists for it).
// This can't verify it actually fits the custom category (that would need real
// AI understanding), but it reliably rejects made-up gibberish like "fasdkl".
async function realWordExists(term) {
  const url = 'https://de.wikipedia.org/w/api.php?action=opensearch'
    + `&search=${encodeURIComponent(term.trim())}&limit=5&namespace=0&format=json`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'StadtLandFluss-Party-Game/1.0 (educational hobby project)' },
    signal: AbortSignal.timeout(4000)
  });
  if (!res.ok) throw new Error('Wikipedia HTTP ' + res.status);
  const data = await res.json();
  const titles = data[1] || [];
  const normTerm = normalize(term);
  return titles.some(t => normalize(t) === normTerm);
}

/**
 * candidates: [{category, answer, ...}], all already verified to start with the correct letter.
 * Returns a Map<candidate, boolean>.
 */
async function validateAnswersFree(candidates) {
  const result = new Map();

  await Promise.all(candidates.map(async (c) => {
    const categoryKey = c.category.trim().toLowerCase();
    try {
      if (categoryKey === 'land') {
        result.set(c, isKnownCountry(c.answer));
      } else if (categoryKey === 'stadt') {
        result.set(c, await wikidataSearchCheck(c.answer, CITY_KEYWORDS));
      } else if (categoryKey === 'fluss') {
        result.set(c, await wikidataSearchCheck(c.answer, RIVER_KEYWORDS));
      } else {
        result.set(c, await realWordExists(c.answer));
      }
    } catch (err) {
      console.error(`Freie Prüfung fehlgeschlagen für "${c.answer}" (${c.category}):`, err.message);
      result.set(c, plausibilityHeuristic(c.answer));
    }
  }));

  return result;
}

module.exports = { validateAnswersFree };
