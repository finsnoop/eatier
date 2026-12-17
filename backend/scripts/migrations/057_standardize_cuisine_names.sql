-- Migration 057: Standardize cuisine names to use country names instead of nationalities
--
-- Why
-- ---
-- Cuisine names were using nationality adjectives (e.g., "Zambian", "Botswanan")
-- instead of country names (e.g., "Zambia", "Botswana"). This is inconsistent and
-- confusing. Country names are the standard convention for cuisine classification.
--
-- This migration updates all cuisine names to use the country name format.

-- ----------------------------------------------------------------------------
-- 1. Update cuisine names in the cuisines table
-- ----------------------------------------------------------------------------

-- Africa
UPDATE cuisines SET name = 'Africa' WHERE slug = 'african' AND name = 'African';
UPDATE cuisines SET name = 'Ethiopia' WHERE slug = 'ethiopian' AND name = 'Ethiopian';
UPDATE cuisines SET name = 'Nigeria' WHERE slug = 'nigerian' AND name = 'Nigerian';
UPDATE cuisines SET name = 'Ghana' WHERE slug = 'ghanaian' AND name = 'Ghanaian';
UPDATE cuisines SET name = 'Kenya' WHERE slug = 'kenyan' AND name = 'Kenyan';
UPDATE cuisines SET name = 'South Africa' WHERE slug = 'south_african' AND name = 'South African';
UPDATE cuisines SET name = 'Morocco' WHERE slug = 'moroccan' AND name = 'Moroccan';
UPDATE cuisines SET name = 'Algeria' WHERE slug = 'algerian' AND name = 'Algerian';
UPDATE cuisines SET name = 'Tunisia' WHERE slug = 'tunisian' AND name = 'Tunisian';
UPDATE cuisines SET name = 'Egypt' WHERE slug = 'egyptian' AND name = 'Egyptian';
UPDATE cuisines SET name = 'Somalia' WHERE slug = 'somali' AND name = 'Somali';
UPDATE cuisines SET name = 'Zimbabwe' WHERE slug = 'zimbabwean' AND name = 'Zimbabwean';
UPDATE cuisines SET name = 'Zambia' WHERE slug = 'zambian' AND name = 'Zambian';
UPDATE cuisines SET name = 'Namibia' WHERE slug = 'namibian' AND name = 'Namibian';
UPDATE cuisines SET name = 'Botswana' WHERE slug = 'botswanan' AND name = 'Botswanan';
UPDATE cuisines SET name = 'Democratic Republic of the Congo' WHERE slug = 'congolese' AND name = 'Congolese';
UPDATE cuisines SET name = 'Senegal' WHERE slug = 'senegalese' AND name = 'Senegalese';
UPDATE cuisines SET name = 'Ivory Coast' WHERE slug = 'ivorian' AND name = 'Ivorian';
UPDATE cuisines SET name = 'Cameroon' WHERE slug = 'cameroonian' AND name = 'Cameroonian';
UPDATE cuisines SET name = 'Uganda' WHERE slug = 'ugandan' AND name = 'Ugandan';
UPDATE cuisines SET name = 'Tanzania' WHERE slug = 'tanzanian' AND name = 'Tanzanian';
UPDATE cuisines SET name = 'Angola' WHERE slug = 'angolan' AND name = 'Angolan';
UPDATE cuisines SET name = 'Mozambique' WHERE slug = 'mozambican' AND name = 'Mozambican';
UPDATE cuisines SET name = 'Madagascar' WHERE slug = 'malagasy' AND name = 'Malagasy';
UPDATE cuisines SET name = 'Mauritius' WHERE slug = 'mauritian' AND name = 'Mauritian';
UPDATE cuisines SET name = 'Sudan' WHERE slug = 'sudanese' AND name = 'Sudanese';
UPDATE cuisines SET name = 'Eritrea' WHERE slug = 'eritrean' AND name = 'Eritrean';
UPDATE cuisines SET name = 'Guinea' WHERE slug = 'guinean' AND name = 'Guinean';
UPDATE cuisines SET name = 'Libya' WHERE slug = 'libyan' AND name = 'Libyan';

-- Middle East
UPDATE cuisines SET name = 'Lebanon' WHERE slug = 'lebanese' AND name = 'Lebanese';
UPDATE cuisines SET name = 'Syria' WHERE slug = 'syrian' AND name = 'Syrian';
UPDATE cuisines SET name = 'Iraq' WHERE slug = 'iraqi' AND name = 'Iraqi';
UPDATE cuisines SET name = 'Iran' WHERE slug = 'iranian' AND name = 'Iranian';
UPDATE cuisines SET name = 'Turkey' WHERE slug = 'turkish' AND name = 'Turkish';
UPDATE cuisines SET name = 'Israel' WHERE slug = 'israeli' AND name = 'Israeli';
UPDATE cuisines SET name = 'Palestine' WHERE slug = 'palestinian' AND name = 'Palestinian';
UPDATE cuisines SET name = 'Saudi Arabia' WHERE slug = 'saudi' AND name = 'Saudi';
UPDATE cuisines SET name = 'Yemen' WHERE slug = 'yemeni' AND name = 'Yemeni';
UPDATE cuisines SET name = 'Oman' WHERE slug = 'omani' AND name = 'Omani';
UPDATE cuisines SET name = 'Qatar' WHERE slug = 'qatari' AND name = 'Qatari';
UPDATE cuisines SET name = 'Bahrain' WHERE slug = 'bahraini' AND name = 'Bahraini';
UPDATE cuisines SET name = 'Kuwait' WHERE slug = 'kuwaiti' AND name = 'Kuwaiti';
UPDATE cuisines SET name = 'United Arab Emirates' WHERE slug = 'emirati' AND name = 'Emirati';
UPDATE cuisines SET name = 'Afghanistan' WHERE slug = 'afghan' AND name = 'Afghan';

-- South Asia
UPDATE cuisines SET name = 'India' WHERE slug = 'indian' AND name = 'Indian';
UPDATE cuisines SET name = 'Pakistan' WHERE slug = 'pakistani' AND name = 'Pakistani';
UPDATE cuisines SET name = 'Bangladesh' WHERE slug = 'bangladeshi' AND name = 'Bangladeshi';
UPDATE cuisines SET name = 'Sri Lanka' WHERE slug = 'sri_lankan' AND name = 'Sri Lankan';
UPDATE cuisines SET name = 'Nepal' WHERE slug = 'nepali' AND name = 'Nepali';
UPDATE cuisines SET name = 'Bhutan' WHERE slug = 'bhutani' AND name = 'Bhutani';
UPDATE cuisines SET name = 'Maldives' WHERE slug = 'maldives' AND name = 'Maldivian';

-- East / Southeast Asia
UPDATE cuisines SET name = 'China' WHERE slug = 'chinese' AND name = 'Chinese';
UPDATE cuisines SET name = 'Japan' WHERE slug = 'japanese' AND name = 'Japanese';
UPDATE cuisines SET name = 'Korea' WHERE slug = 'korean' AND name = 'Korean';
UPDATE cuisines SET name = 'Mongolia' WHERE slug = 'mongolian' AND name = 'Mongolian';
UPDATE cuisines SET name = 'Taiwan' WHERE slug = 'taiwanese' AND name = 'Taiwanese';
UPDATE cuisines SET name = 'Vietnam' WHERE slug = 'vietnamese' AND name = 'Vietnamese';
UPDATE cuisines SET name = 'Thailand' WHERE slug = 'thai' AND name = 'Thai';
UPDATE cuisines SET name = 'Cambodia' WHERE slug = 'cambodian' AND name = 'Cambodian';
UPDATE cuisines SET name = 'Laos' WHERE slug = 'laotian' AND name = 'Laotian';
UPDATE cuisines SET name = 'Myanmar' WHERE slug = 'burmese' AND name = 'Burmese';
UPDATE cuisines SET name = 'Indonesia' WHERE slug = 'indonesian' AND name = 'Indonesian';
UPDATE cuisines SET name = 'Malaysia' WHERE slug = 'malaysian' AND name = 'Malaysian';
UPDATE cuisines SET name = 'Singapore' WHERE slug = 'singaporean' AND name = 'Singaporean';
UPDATE cuisines SET name = 'Philippines' WHERE slug = 'filipino' AND name = 'Filipino';

-- Europe
UPDATE cuisines SET name = 'Italy' WHERE slug = 'italian' AND name = 'Italian';
UPDATE cuisines SET name = 'France' WHERE slug = 'french' AND name = 'French';
UPDATE cuisines SET name = 'Spain' WHERE slug = 'spanish' AND name = 'Spanish';
UPDATE cuisines SET name = 'Greece' WHERE slug = 'greek' AND name = 'Greek';
UPDATE cuisines SET name = 'Portugal' WHERE slug = 'portuguese' AND name = 'Portuguese';
UPDATE cuisines SET name = 'Germany' WHERE slug = 'german' AND name = 'German';
UPDATE cuisines SET name = 'United Kingdom' WHERE slug = 'british' AND name = 'British';
UPDATE cuisines SET name = 'Ireland' WHERE slug = 'irish' AND name = 'Irish';
UPDATE cuisines SET name = 'Netherlands' WHERE slug = 'dutch' AND name = 'Dutch';
UPDATE cuisines SET name = 'Belgium' WHERE slug = 'belgian' AND name = 'Belgian';
UPDATE cuisines SET name = 'Switzerland' WHERE slug = 'swiss' AND name = 'Swiss';
UPDATE cuisines SET name = 'Austria' WHERE slug = 'austrian' AND name = 'Austrian';
UPDATE cuisines SET name = 'Sweden' WHERE slug = 'swedish' AND name = 'Swedish';
UPDATE cuisines SET name = 'Norway' WHERE slug = 'norwegian' AND name = 'Norwegian';
UPDATE cuisines SET name = 'Denmark' WHERE slug = 'danish' AND name = 'Danish';
UPDATE cuisines SET name = 'Finland' WHERE slug = 'finnish' AND name = 'Finnish';
UPDATE cuisines SET name = 'Poland' WHERE slug = 'polish' AND name = 'Polish';
UPDATE cuisines SET name = 'Czech Republic' WHERE slug = 'czech' AND name = 'Czech';
UPDATE cuisines SET name = 'Hungary' WHERE slug = 'hungarian' AND name = 'Hungarian';
UPDATE cuisines SET name = 'Romania' WHERE slug = 'romanian' AND name = 'Romanian';
UPDATE cuisines SET name = 'Ukraine' WHERE slug = 'ukrainian' AND name = 'Ukrainian';
UPDATE cuisines SET name = 'Russia' WHERE slug = 'russian' AND name = 'Russian';
UPDATE cuisines SET name = 'Iceland' WHERE slug = 'icelandic' AND name = 'Icelandic';
UPDATE cuisines SET name = 'Scotland' WHERE slug = 'scottish' AND name = 'Scottish';
UPDATE cuisines SET name = 'Wales' WHERE slug = 'welsh' AND name = 'Welsh';

-- Americas
UPDATE cuisines SET name = 'Mexico' WHERE slug = 'mexican' AND name = 'Mexican';
UPDATE cuisines SET name = 'United States' WHERE slug = 'american' AND name = 'American';
UPDATE cuisines SET name = 'Canada' WHERE slug = 'canadian' AND name = 'Canadian';
UPDATE cuisines SET name = 'Jamaica' WHERE slug = 'jamaican' AND name = 'Jamaican';
UPDATE cuisines SET name = 'Peru' WHERE slug = 'peruvian' AND name = 'Peruvian';
UPDATE cuisines SET name = 'Brazil' WHERE slug = 'brazilian' AND name = 'Brazilian';
UPDATE cuisines SET name = 'Argentina' WHERE slug = 'argentine' AND name = 'Argentine';
UPDATE cuisines SET name = 'Chile' WHERE slug = 'chilean' AND name = 'Chilean';
UPDATE cuisines SET name = 'Colombia' WHERE slug = 'colombian' AND name = 'Colombian';
UPDATE cuisines SET name = 'Venezuela' WHERE slug = 'venezuelan' AND name = 'Venezuelan';
UPDATE cuisines SET name = 'Ecuador' WHERE slug = 'ecuadorian' AND name = 'Ecuadorian';
UPDATE cuisines SET name = 'Bolivia' WHERE slug = 'bolivian' AND name = 'Bolivian';
UPDATE cuisines SET name = 'Paraguay' WHERE slug = 'paraguayan' AND name = 'Paraguayan';
UPDATE cuisines SET name = 'Uruguay' WHERE slug = 'uruguayan' AND name = 'Uruguayan';
UPDATE cuisines SET name = 'Cuba' WHERE slug = 'cuban' AND name = 'Cuban';
UPDATE cuisines SET name = 'Dominican Republic' WHERE slug = 'dominican' AND name = 'Dominican';
UPDATE cuisines SET name = 'Haiti' WHERE slug = 'haitian' AND name = 'Haitian';
UPDATE cuisines SET name = 'Bahamas' WHERE slug = 'bahamian' AND name = 'Bahamian';
UPDATE cuisines SET name = 'Barbados' WHERE slug = 'barbadian' AND name = 'Barbadian';
UPDATE cuisines SET name = 'Guyana' WHERE slug = 'guyanese' AND name = 'Guyanese';
UPDATE cuisines SET name = 'Trinidad' WHERE slug = 'trinidadian' AND name = 'Trinidadian';

-- Oceania
UPDATE cuisines SET name = 'Australia' WHERE slug = 'australian' AND name = 'Australian';
UPDATE cuisines SET name = 'New Zealand' WHERE slug = 'new_zealand' AND name = 'New Zealand';

-- ----------------------------------------------------------------------------
-- 2. Update slug values to match country names (optional, for consistency)
-- ----------------------------------------------------------------------------
-- Note: We keep the original slugs for backward compatibility with existing data
-- but update the display names to country names.

-- ----------------------------------------------------------------------------
-- 3. Update any references in specialist_profiles and specialist_services
-- ----------------------------------------------------------------------------
-- The cuisines column in these tables stores arrays of cuisine slugs, not names,
-- so no update is needed there. The slugs remain the same for backward compatibility.
