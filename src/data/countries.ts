import { NIGERIAN_STATES } from './demoData';

export const OTHER_COUNTRY_OPTION = 'Other';

/**
 * Complete alphabetical list of sovereign countries and widely recognized territories (ISO 3166-1).
 * Excludes generic labels like "Other" — "Other" is handled separately as a pinned bottom option
 * that reveals a required "Enter Country" text field.
 */
export const ALL_COUNTRIES: readonly string[] = [
  'Afghanistan',
  'Albania',
  'Algeria',
  'Andorra',
  'Angola',
  'Antigua and Barbuda',
  'Argentina',
  'Armenia',
  'Australia',
  'Austria',
  'Azerbaijan',
  'Bahamas',
  'Bahrain',
  'Bangladesh',
  'Barbados',
  'Belarus',
  'Belgium',
  'Belize',
  'Benin',
  'Bhutan',
  'Bolivia',
  'Bosnia and Herzegovina',
  'Botswana',
  'Brazil',
  'Brunei',
  'Bulgaria',
  'Burkina Faso',
  'Burundi',
  'Cabo Verde',
  'Cambodia',
  'Cameroon',
  'Canada',
  'Central African Republic',
  'Chad',
  'Chile',
  'China',
  'Colombia',
  'Comoros',
  'Congo (Democratic Republic of the)',
  'Congo (Republic of the)',
  'Costa Rica',
  "Côte d'Ivoire",
  'Croatia',
  'Cuba',
  'Cyprus',
  'Czechia',
  'Denmark',
  'Djibouti',
  'Dominica',
  'Dominican Republic',
  'Ecuador',
  'Egypt',
  'El Salvador',
  'Equatorial Guinea',
  'Eritrea',
  'Estonia',
  'Eswatini',
  'Ethiopia',
  'Fiji',
  'Finland',
  'France',
  'Gabon',
  'Gambia',
  'Georgia',
  'Germany',
  'Ghana',
  'Greece',
  'Grenada',
  'Guatemala',
  'Guinea',
  'Guinea-Bissau',
  'Guyana',
  'Haiti',
  'Honduras',
  'Hong Kong',
  'Hungary',
  'Iceland',
  'India',
  'Indonesia',
  'Iran',
  'Iraq',
  'Ireland',
  'Israel',
  'Italy',
  'Jamaica',
  'Japan',
  'Jordan',
  'Kazakhstan',
  'Kenya',
  'Kiribati',
  'Korea (North)',
  'Korea (South)',
  'Kosovo',
  'Kuwait',
  'Kyrgyzstan',
  'Laos',
  'Latvia',
  'Lebanon',
  'Lesotho',
  'Liberia',
  'Libya',
  'Liechtenstein',
  'Lithuania',
  'Luxembourg',
  'Macao',
  'Madagascar',
  'Malawi',
  'Malaysia',
  'Maldives',
  'Mali',
  'Malta',
  'Marshall Islands',
  'Mauritania',
  'Mauritius',
  'Mexico',
  'Micronesia',
  'Moldova',
  'Monaco',
  'Mongolia',
  'Montenegro',
  'Morocco',
  'Mozambique',
  'Myanmar',
  'Namibia',
  'Nauru',
  'Nepal',
  'Netherlands',
  'New Zealand',
  'Nicaragua',
  'Niger',
  'Nigeria',
  'North Macedonia',
  'Norway',
  'Oman',
  'Pakistan',
  'Palau',
  'Palestine',
  'Panama',
  'Papua New Guinea',
  'Paraguay',
  'Peru',
  'Philippines',
  'Poland',
  'Portugal',
  'Puerto Rico',
  'Qatar',
  'Romania',
  'Russia',
  'Rwanda',
  'Saint Kitts and Nevis',
  'Saint Lucia',
  'Saint Vincent and the Grenadines',
  'Samoa',
  'San Marino',
  'Sao Tome and Principe',
  'Saudi Arabia',
  'Senegal',
  'Serbia',
  'Seychelles',
  'Sierra Leone',
  'Singapore',
  'Slovakia',
  'Slovenia',
  'Solomon Islands',
  'Somalia',
  'South Africa',
  'South Sudan',
  'Spain',
  'Sri Lanka',
  'Sudan',
  'Suriname',
  'Sweden',
  'Switzerland',
  'Syria',
  'Taiwan',
  'Tajikistan',
  'Tanzania',
  'Thailand',
  'Timor-Leste',
  'Togo',
  'Tonga',
  'Trinidad and Tobago',
  'Tunisia',
  'Turkey',
  'Turkmenistan',
  'Tuvalu',
  'Uganda',
  'Ukraine',
  'United Arab Emirates',
  'United Kingdom',
  'United States',
  'Uruguay',
  'Uzbekistan',
  'Vanuatu',
  'Vatican City',
  'Venezuela',
  'Vietnam',
  'Yemen',
  'Zambia',
  'Zimbabwe',
];

const COUNTRY_LOOKUP = new Map<string, string>(
  ALL_COUNTRIES.map((c) => [c.toLowerCase(), c])
);

export function isKnownCountry(value?: string): boolean {
  if (!value) return false;
  return COUNTRY_LOOKUP.has(value.trim().toLowerCase());
}

/**
 * Normalizes a country input string:
 * - Collapses consecutive spaces and trims leading/trailing whitespace.
 * - Rejects literal "Other" (case-insensitive) and "Not specified" as invalid saved country names,
 *   returning empty string so they are never persisted as the saved country.
 * - Canonicalizes casing for standard list entries while preserving custom manual entries verbatim.
 */
export function normalizeCountryInput(raw?: string | null): string {
  if (!raw) return '';
  const collapsed = String(raw).replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  const lower = collapsed.toLowerCase();
  if (lower === 'other' || lower === 'not specified') {
    return '';
  }
  return COUNTRY_LOOKUP.get(lower) || collapsed;
}

/**
 * Validates country state before form submission.
 * Ensures:
 * - Manual "Other" entry cannot be empty, whitespace-only, or literally "Other".
 * - Required country fields cannot be left empty.
 */
export function validateCountrySelection(params: {
  country: string;
  isOtherSelected?: boolean;
  required?: boolean;
}): string | null {
  const { country, isOtherSelected = false, required = false } = params;
  const trimmed = String(country || '').replace(/\s+/g, ' ').trim();
  const lower = trimmed.toLowerCase();

  if (isOtherSelected) {
    if (!trimmed) {
      return 'Please enter your country name in the "Enter Country" field.';
    }
    if (lower === 'other') {
      return 'Please type your actual country name instead of "Other".';
    }
    if (trimmed.length < 2) {
      return 'Please enter a valid country name (at least 2 characters).';
    }
    return null;
  }

  if (lower === 'other') {
    return 'Please enter your actual country name.';
  }

  if (required && !trimmed) {
    return 'Please select your country.';
  }

  return null;
}

/**
 * Safe read-only display helper for client records.
 * Preserves any saved country verbatim (including custom "Other" entries).
 * Only falls back to "Nigeria" when country is missing AND state is an authoritative Nigerian state.
 * Never forces "Nigeria" onto foreign or unspecified records.
 */
export function getClientDisplayCountry(client: { country?: string; state?: string } | null | undefined): string {
  if (!client) return 'Not specified';
  const saved = String(client.country || '').trim();
  if (saved && saved.toLowerCase() !== 'not specified' && saved.toLowerCase() !== 'other') {
    return saved;
  }
  if (client.state && NIGERIAN_STATES.includes(client.state)) {
    return 'Nigeria';
  }
  return 'Not specified';
}
