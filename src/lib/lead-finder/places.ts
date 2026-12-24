export type Place = { name: string; lat: number; lon: number };

const ONTARIO: [string, number, number][] = [
  ["London", 42.984, -81.246], ["St. Thomas", 42.778, -81.175], ["Strathroy", 42.957, -81.622], ["Woodstock", 43.13, -80.747],
  ["Ingersoll", 43.039, -80.884], ["Tillsonburg", 42.862, -80.727], ["Stratford", 43.37, -80.982], ["St. Marys", 43.259, -81.142],
  ["Exeter", 43.348, -81.48], ["Goderich", 43.743, -81.713], ["Sarnia", 42.975, -82.404], ["Chatham", 42.404, -82.191],
  ["Windsor", 42.317, -83.036], ["Leamington", 42.053, -82.6], ["Kitchener", 43.452, -80.493], ["Waterloo", 43.464, -80.52],
  ["Cambridge", 43.36, -80.315], ["Guelph", 43.545, -80.248], ["Brantford", 43.139, -80.264], ["Simcoe", 42.837, -80.304],
  ["Hamilton", 43.256, -79.869], ["Burlington", 43.325, -79.8], ["Oakville", 43.467, -79.687], ["Milton", 43.518, -79.877],
  ["Mississauga", 43.589, -79.644], ["Brampton", 43.731, -79.762], ["Toronto", 43.653, -79.383], ["Etobicoke", 43.62, -79.513],
  ["North York", 43.762, -79.411], ["Scarborough", 43.777, -79.231], ["Vaughan", 43.837, -79.508], ["Markham", 43.856, -79.337],
  ["Richmond Hill", 43.882, -79.44], ["Newmarket", 44.056, -79.461], ["Aurora", 44.006, -79.45], ["Pickering", 43.838, -79.086],
  ["Ajax", 43.851, -79.02], ["Whitby", 43.898, -78.943], ["Oshawa", 43.897, -78.866], ["Barrie", 44.389, -79.69],
  ["Orillia", 44.608, -79.42], ["Collingwood", 44.5, -80.217], ["Owen Sound", 44.567, -80.943], ["Orangeville", 43.92, -80.094],
  ["St. Catharines", 43.159, -79.247], ["Niagara Falls", 43.09, -79.085], ["Welland", 42.993, -79.249], ["Grimsby", 43.2, -79.566],
  ["Peterborough", 44.305, -78.32], ["Cobourg", 43.96, -78.165], ["Belleville", 44.163, -77.383], ["Kingston", 44.231, -76.486],
  ["Brockville", 44.59, -75.684], ["Cornwall", 45.021, -74.73], ["Ottawa", 45.421, -75.697], ["Kanata", 45.309, -75.913],
  ["Nepean", 45.335, -75.724], ["Pembroke", 45.826, -77.11], ["North Bay", 46.309, -79.461], ["Sudbury", 46.492, -80.993],
  ["Sault Ste. Marie", 46.522, -84.346], ["Timmins", 48.477, -81.33], ["Thunder Bay", 48.382, -89.246], ["Kenora", 49.767, -94.489],
  ["Huntsville", 45.326, -79.218], ["Bracebridge", 45.042, -79.31], ["Midland", 44.75, -79.886], ["Fergus", 43.706, -80.377],
  ["Petawawa", 45.898, -77.282], ["Trenton", 44.1, -77.576], ["Borden", 44.272, -79.913], ["Gatineau", 45.477, -75.701]
];

export const PLACES: Place[] = ONTARIO.map(([name, lat, lon]) => ({ name, lat, lon }));

const ALIASES: Record<string, string> = { "st thomas": "St. Thomas", "saint thomas": "St. Thomas", "st marys": "St. Marys", "st catharines": "St. Catharines", "greater sudbury": "Sudbury", "sault ste marie": "Sault Ste. Marie", "cfb borden": "Borden", "cfb trenton": "Trenton", "cfb petawawa": "Petawawa" };

function squash(value: string): string {
  return ` ${value.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/\./g, "").replace(/[^a-z0-9]+/g, " ").trim()} `;
}

const LOOKUP = new Map<string, Place>();
for (const place of PLACES) LOOKUP.set(squash(place.name).trim(), place);
for (const [alias, name] of Object.entries(ALIASES)) LOOKUP.set(alias, LOOKUP.get(squash(name).trim())!);

/** The Ontario place a city field names, or null. */
export function placeForCity(city: string): Place | null {
  return LOOKUP.get(squash(city).trim()) ?? null;
}

/** The first known place named anywhere in free text (a tender title, a delivery address). Longest names first, so "North York" beats "York". */
export function placeInText(text: string): Place | null {
  const haystack = squash(text);
  const keys = [...LOOKUP.keys()].sort((a, b) => b.length - a.length);
  for (const key of keys) if (haystack.includes(` ${key} `)) return LOOKUP.get(key)!;
  return null;
}

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.sqrt(h)));
}
