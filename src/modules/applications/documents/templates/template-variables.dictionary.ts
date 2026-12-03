import { TemplateScope } from '../../../../common/enums/template-scope.enum';

export interface TemplateVariableItem {
  tag: string;
  rawKey: string;
  label: string;
  modelName: string;
  description?: string;
  sampleValue: string;
}

export interface TemplateCategoryConfig {
  id: string;
  label: string;
  iconName: string;
  items: TemplateVariableItem[];
}

const CITIZEN_CATEGORY: TemplateCategoryConfig = {
  id: 'citizen',
  label: 'Fuqaro (Citizen)',
  iconName: 'User',
  items: [
    {
      tag: '{{citizen.full_name}}',
      rawKey: 'citizen.full_name',
      label: 'To‘liq F.I.Sh. (full_name)',
      modelName: 'Citizen',
      description: 'Fuqaroning to‘liq familiyasi, ismi va otasining ismi',
      sampleValue: 'Ergashev Sanjar To‘g‘aymurodovich',
    },
    {
      tag: '{{citizen.short_name}}',
      rawKey: 'citizen.short_name',
      label: 'Qisqa F.I.Sh. (short_name)',
      modelName: 'Citizen',
      description: 'Initsial va familiya (masalan: S.Ergashev)',
      sampleValue: 'S.Ergashev',
    },
    {
      tag: '{{citizen.first_name}}',
      rawKey: 'citizen.first_name',
      label: 'Ismi (first_name)',
      modelName: 'Citizen',
      sampleValue: 'Sanjar',
    },
    {
      tag: '{{citizen.last_name}}',
      rawKey: 'citizen.last_name',
      label: 'Familiyasi (last_name)',
      modelName: 'Citizen',
      sampleValue: 'Ergashev',
    },
    {
      tag: '{{citizen.middle_name}}',
      rawKey: 'citizen.middle_name',
      label: 'Otasining ismi (middle_name)',
      modelName: 'Citizen',
      sampleValue: 'To‘g‘aymurodovich',
    },
    {
      tag: '{{citizen.phone_number}}',
      rawKey: 'citizen.phone_number',
      label: 'Telefon raqami (phone_number)',
      modelName: 'Citizen',
      sampleValue: '+998901234567',
    },
    {
      tag: '{{citizen.passport}}',
      rawKey: 'citizen.passport',
      label: 'Pasport seriya va raqami (passport)',
      modelName: 'Citizen',
      sampleValue: 'AA1234567',
    },
    {
      tag: '{{citizen.pinfl}}',
      rawKey: 'citizen.pinfl',
      label: 'JSHSHIR (pinfl)',
      modelName: 'Citizen',
      sampleValue: '30906781230012',
    },
    {
      tag: '{{citizen.birth_date}}',
      rawKey: 'citizen.birth_date',
      label: 'Tug‘ilgan sanasi (YYYY-MM-DD)',
      modelName: 'Citizen',
      sampleValue: '1985-06-15',
    },
    {
      tag: '{{citizen.birth_date_text}}',
      rawKey: 'citizen.birth_date_text',
      label: 'Tug‘ilgan sanasi (so‘z bilan)',
      modelName: 'Citizen',
      sampleValue: '«15» iyun 1985 yil',
    },
    {
      tag: '{{citizen.gender}}',
      rawKey: 'citizen.gender',
      label: 'Jinsi (gender)',
      modelName: 'Citizen',
      sampleValue: 'Erkak',
    },
    {
      tag: '{{citizen.address}}',
      rawKey: 'citizen.address',
      label: 'Yashash manzili (address)',
      modelName: 'Citizen',
      sampleValue: 'Qarshi shahri, Mustaqillik MFY, 12-uy',
    },
    {
      tag: '{{citizen.district.name}}',
      rawKey: 'citizen.district.name',
      label: 'Yashash tumani (district.name)',
      modelName: 'Citizen',
      sampleValue: 'Qarshi shahri',
    },
    {
      tag: '{{citizen.neighborhood.name}}',
      rawKey: 'citizen.neighborhood.name',
      label: 'Yashash mahallasi (neighborhood.name)',
      modelName: 'Citizen',
      sampleValue: 'Mustaqillik MFY',
    },
    {
      tag: '{{citizen.occupation}}',
      rawKey: 'citizen.occupation',
      label: 'Kasbi / Mashg‘uloti (occupation)',
      modelName: 'Citizen',
      sampleValue: 'Maktab o‘qituvchisi',
    },
    {
      tag: '{{citizen.workplace}}',
      rawKey: 'citizen.workplace',
      label: 'Ish joyi va lavozimi (workplace)',
      modelName: 'Citizen',
      sampleValue: 'Qarshi shahar 3-maktab, o‘qituvchi',
    },
  ],
};

const APPLICATION_CATEGORY: TemplateCategoryConfig = {
  id: 'application',
  label: 'Ariza (Application)',
  iconName: 'FileText',
  items: [
    {
      tag: '{{application.application_number}}',
      rawKey: 'application.application_number',
      label: 'Ariza raqami (application_number)',
      modelName: 'Application',
      sampleValue: 'E-54012',
    },
    {
      tag: '{{application.date}}',
      rawKey: 'application.date',
      label: 'Ariza sanasi (so‘z bilan)',
      modelName: 'Application',
      sampleValue: '«28» noyabr 2026 yil',
    },
    {
      tag: '{{application.date_short}}',
      rawKey: 'application.date_short',
      label: 'Ariza sanasi (DD.MM.YYYY)',
      modelName: 'Application',
      sampleValue: '28.11.2026',
    },
    {
      tag: '{{application.description}}',
      rawKey: 'application.description',
      label: 'Ariza bayoni / fabulasi (description)',
      modelName: 'Application',
      sampleValue: 'Telegram orqali noma’lum shaxs bank kartasidan pul yechib olganligi haqida',
    },
    {
      tag: '{{application.officer_notes}}',
      rawKey: 'application.officer_notes',
      label: 'Xodim qaydlari / Izoh (officer_notes)',
      modelName: 'Application',
      sampleValue: 'Tezkor surishtiruv harakatlari olib borilmoqda',
    },
    {
      tag: '{{application.status}}',
      rawKey: 'application.status',
      label: 'Ariza statusi (status)',
      modelName: 'Application',
      sampleValue: 'Jarayonda',
    },
    {
      tag: '{{application.source}}',
      rawKey: 'application.source',
      label: 'Murojaat manbasi (source)',
      modelName: 'Application',
      sampleValue: '102 / E-material',
    },
    {
      tag: '{{application.department_service}}',
      rawKey: 'application.department_service',
      label: 'Sohaviy xizmat (department_service)',
      modelName: 'Application',
      sampleValue: 'Kiberjinoyatlarga qarshi kurashish',
    },
    {
      tag: '{{application.awareness_status}}',
      rawKey: 'application.awareness_status',
      label: 'Targ‘ibot holati (awareness_status)',
      modelName: 'Application',
      sampleValue: 'IIB targ‘ibot qilgan, bilmasdan bosgan',
    },
    {
      tag: '{{application.decision_type}}',
      rawKey: 'application.decision_type',
      label: 'Yakuniy qaror turi (decision_type)',
      modelName: 'Application',
      sampleValue: 'Jinoyat ishi qo‘zg‘atilgan',
    },
    {
      tag: '{{application.decision_number}}',
      rawKey: 'application.decision_number',
      label: 'Qaror / JI raqami (decision_number)',
      modelName: 'Application',
      sampleValue: '180012/2026-14',
    },
    {
      tag: '{{application.rejection_reason}}',
      rawKey: 'application.rejection_reason',
      label: 'Rad etish asosi (rejection_reason)',
      modelName: 'Application',
      sampleValue: 'JPK 83-modda 2-qismi',
    },
    {
      tag: '{{application.appeal_type}}',
      rawKey: 'application.appeal_type',
      label: 'Murojaat turi (appeal_type)',
      modelName: 'Application',
      sampleValue: 'Ariza',
    },
    {
      tag: '{{application.submission_form}}',
      rawKey: 'application.submission_form',
      label: 'Murojaat shakli (submission_form)',
      modelName: 'Application',
      sampleValue: 'Elektron',
    },
    {
      tag: '{{application.repeat_type}}',
      rawKey: 'application.repeat_type',
      label: 'Takroriylik darajasi (repeat_type)',
      modelName: 'Application',
      sampleValue: 'Birlamchi',
    },
    {
      tag: '{{application.root_number}}',
      rawKey: 'application.root_number',
      label: 'Birlamchi ariza raqami (root_number)',
      modelName: 'Application',
      sampleValue: 'E-11027',
    },
  ],
};

const CRIME_CATEGORY: TemplateCategoryConfig = {
  id: 'crime',
  label: 'Jinoyat turi va Usuli (Crime)',
  iconName: 'Scale',
  items: [
    {
      tag: '{{crime.article}}',
      rawKey: 'crime.article',
      label: 'Jinoyat moddasi (article)',
      modelName: 'Crime',
      sampleValue: '168-modda',
    },
    {
      tag: '{{crime.full_article}}',
      rawKey: 'crime.full_article',
      label: 'To‘liq modda, qism va band (full_article)',
      modelName: 'Crime',
      sampleValue: '168-modda 3-qismi v-bandi',
    },
    {
      tag: '{{crime.title}}',
      rawKey: 'crime.title',
      label: 'Jinoyat nomi (title)',
      modelName: 'Crime',
      sampleValue: 'Firibgarlik',
    },
    {
      tag: '{{crime.gravity}}',
      rawKey: 'crime.gravity',
      label: 'Og‘irlik darajasi (gravity)',
      modelName: 'Crime',
      sampleValue: 'Og‘ir',
    },
    {
      tag: '{{crime.method}}',
      rawKey: 'crime.method',
      label: 'Sodir etish usuli (method)',
      modelName: 'CrimeMethod',
      sampleValue: 'Onlayn savdo',
    },
    {
      tag: '{{crime.method_group}}',
      rawKey: 'crime.method_group',
      label: 'Usul guruhi (method_group)',
      modelName: 'CrimeMethod',
      sampleValue: 'Ijtimoiy muhandislik',
    },
  ],
};

const DISTRICT_CATEGORY: TemplateCategoryConfig = {
  id: 'district',
  label: 'Tuman / Bo‘lim (District)',
  iconName: 'Building2',
  items: [
    {
      tag: '{{district.name}}',
      rawKey: 'district.name',
      label: 'Tuman / Shahar nomi (district.name)',
      modelName: 'District',
      sampleValue: 'Qarshi shahri',
    },
  ],
};

const VICTIM_CARD_CATEGORY: TemplateCategoryConfig = {
  id: 'victim_card',
  label: 'Jabrlanuvchi kartasi (Card)',
  iconName: 'CreditCard',
  items: [
    {
      tag: '{{victim_card.card_number}}',
      rawKey: 'victim_card.card_number',
      label: 'Karta raqami (card_number)',
      modelName: 'Card',
      sampleValue: '8600 1234 5678 9012',
    },
    {
      tag: '{{victim_card.masked_number}}',
      rawKey: 'victim_card.masked_number',
      label: 'Yashirilgan raqam (masked_number)',
      modelName: 'Card',
      sampleValue: '8600 **** **** 9012',
    },
    {
      tag: '{{victim_card.full_name}}',
      rawKey: 'victim_card.full_name',
      label: 'Karta egasi F.I.Sh. (full_name)',
      modelName: 'Card',
      sampleValue: 'Sanjar Ergashev',
    },
    {
      tag: '{{victim_card.bank.name}}',
      rawKey: 'victim_card.bank.name',
      label: 'Bank nomi (bank.name)',
      modelName: 'Card',
      sampleValue: 'O‘zmilliybank',
    },
    {
      tag: '{{victim_card.bank.mfo}}',
      rawKey: 'victim_card.bank.mfo',
      label: 'Bank MFO kodi (bank.mfo)',
      modelName: 'Card',
      sampleValue: '00450',
    },
  ],
};

const FRAUD_CARD_CATEGORY: TemplateCategoryConfig = {
  id: 'fraud_card',
  label: 'Firibgar / Tranzit karta (Card)',
  iconName: 'ShieldAlert',
  items: [
    {
      tag: '{{fraud_card.card_number}}',
      rawKey: 'fraud_card.card_number',
      label: 'Firibgar karta raqami (card_number)',
      modelName: 'Card',
      sampleValue: '9860 9988 7766 5544',
    },
    {
      tag: '{{fraud_card.masked_number}}',
      rawKey: 'fraud_card.masked_number',
      label: 'Yashirilgan raqam (masked_number)',
      modelName: 'Card',
      sampleValue: '9860 **** **** 5544',
    },
    {
      tag: '{{fraud_card.full_name}}',
      rawKey: 'fraud_card.full_name',
      label: 'Firibgar karta egasi (full_name)',
      modelName: 'Card',
      sampleValue: 'Aliyev Vali Karimovich',
    },
    {
      tag: '{{fraud_card.bank.name}}',
      rawKey: 'fraud_card.bank.name',
      label: 'Bank nomi (bank.name)',
      modelName: 'Card',
      sampleValue: 'Kapitalbank',
    },
  ],
};

const DEFAULT_SUSPECT_CATEGORY: TemplateCategoryConfig = {
  id: 'suspect',
  label: 'Gumonlanuvchi / Raqamli izlar (Suspect)',
  iconName: 'ShieldAlert',
  items: [
    {
      tag: '{{suspect.details}}',
      rawKey: 'suspect.details',
      label: 'To‘liq daraxt / parametrlar zanjiri (details)',
      modelName: 'Suspect',
      sampleValue: 'telegram ➔ username ➔ @tilav_web; telefon: +998901234567',
    },
    {
      tag: '{{suspect.usernames}}',
      rawKey: 'suspect.usernames',
      label: 'Username / Niklar (usernames)',
      modelName: 'Suspect',
      sampleValue: '@tilav_web',
    },
    {
      tag: '{{suspect.phones}}',
      rawKey: 'suspect.phones',
      label: 'Telefon raqamlar (phones)',
      modelName: 'Suspect',
      sampleValue: '+998901234567',
    },
    {
      tag: '{{suspect.cards}}',
      rawKey: 'suspect.cards',
      label: 'Plastik kartalar (cards)',
      modelName: 'Suspect',
      sampleValue: '9860 1234 5678 9012',
    },
    {
      tag: '{{#suspect_tree}} • {{path}}\n{{/suspect_tree}}',
      rawKey: 'suspect_tree',
      label: 'Raqamli izlar sikli (suspect_tree)',
      modelName: 'Suspect',
      sampleValue: '• telegram ➔ username ➔ @tilav_web',
    },
  ],
};

const TRANSFER_SINGLE_CATEGORY: TemplateCategoryConfig = {
  id: 'transfer',
  label: 'Asosiy to‘lov o‘tkazmasi (Transfer)',
  iconName: 'CreditCard',
  items: [
    {
      tag: '{{transfer.amount}}',
      rawKey: 'transfer.amount',
      label: 'O‘tkazma summasi (amount)',
      modelName: 'Transfer',
      sampleValue: '2 500 000',
    },
    {
      tag: '{{transfer.amount_words}}',
      rawKey: 'transfer.amount_words',
      label: 'Summa so‘z bilan (amount_words)',
      modelName: 'Transfer',
      sampleValue: 'ikki million besh yuz ming so‘m',
    },
    {
      tag: '{{transfer.transfer_date}}',
      rawKey: 'transfer.transfer_date',
      label: 'O‘tkazma sanasi (transfer_date)',
      modelName: 'Transfer',
      sampleValue: '28.11.2026',
    },
    {
      tag: '{{transfer.transfer_time}}',
      rawKey: 'transfer.transfer_time',
      label: 'O‘tkazma vaqti (transfer_time)',
      modelName: 'Transfer',
      sampleValue: '14:22',
    },
    {
      tag: '{{transfer.payment_provider.name}}',
      rawKey: 'transfer.payment_provider.name',
      label: 'To‘lov ilovasi (payment_provider.name)',
      modelName: 'Transfer',
      sampleValue: 'Payme',
    },
  ],
};

const TRANSFERS_LOOP_CATEGORY: TemplateCategoryConfig = {
  id: 'transfers',
  label: 'Barcha o‘tkazmalar sikli (Transfers Loop)',
  iconName: 'Layers',
  items: [
    {
      tag: '{{#transfers}}{{index}}. {{from_card}} ➔ {{to_card}} ({{amount}} {{currency}}, {{transfer_date}} {{transfer_time}})\n{{/transfers}}',
      rawKey: '#transfers',
      label: 'Tayyor o‘tkazmalar ro‘yxati sikli',
      modelName: 'Transfer',
      sampleValue: '1. 8600... ➔ 9860... (2 500 000 UZS, 28.11.2026 14:22)',
    },
    {
      tag: '{{#damages}}{{index}}. {{damage_type}} — {{organization_name}}: {{amount}} {{currency}}\n{{/damages}}',
      rawKey: '#damages',
      label: 'Kartasiz moddiy zararlar sikli (damages)',
      modelName: 'Damage',
      sampleValue: '1. ONLINE_CREDIT — Uzum Bank: 18 000 000 UZS',
    },
  ],
};

const CUSTOM_FIELDS_CATEGORY: TemplateCategoryConfig = {
  id: 'custom',
  label: 'Dinamik maydonlar (Custom Fields)',
  iconName: 'PlusCircle',
  items: [
    {
      tag: '{{custom.<maydon_kaliti>}}',
      rawKey: 'custom.<maydon_kaliti>',
      label: 'Dinamik maydon qiymati',
      modelName: 'CustomField',
      sampleValue: '{{custom.dalil_tavsifi}}',
    },
    {
      tag: '{{custom.<kalit>.full_name}}',
      rawKey: 'custom.<kalit>.full_name',
      label: 'Dinamik fuqaro F.I.Sh.',
      modelName: 'CustomField',
      sampleValue: '{{custom.gumonlanuvchi.full_name}}',
    },
  ],
};

const OFFICER_AND_HEAD_CATEGORY: TemplateCategoryConfig = {
  id: 'officer',
  label: 'Xodim va Rahbariyat (Officer & Head)',
  iconName: 'BadgeAlert',
  items: [
    {
      tag: '{{head.title}}',
      rawKey: 'head.title',
      label: 'Boshqarma boshlig‘i (Shapka / Kimga)',
      modelName: 'Head',
      sampleValue: 'Qashqadaryo viloyati IIB boshlig‘i polkovnik A.S.Ismoilovga',
    },
    {
      tag: '{{officer.full_name}}',
      rawKey: 'officer.full_name',
      label: 'Xodim F.I.Sh. (full_name)',
      modelName: 'Officer',
      sampleValue: 'Qodirov Ali',
    },
    {
      tag: '{{officer.position}}',
      rawKey: 'officer.position',
      label: 'Xodim lavozimi (position)',
      modelName: 'Officer',
      sampleValue: 'Qashqadaryo viloyati IIB KQKB katta tezkor vakili',
    },
    {
      tag: '{{officer.phone_number}}',
      rawKey: 'officer.phone_number',
      label: 'Xodim telefoni (phone_number)',
      modelName: 'Officer',
      sampleValue: '+998901234567',
    },
  ],
};

const SYSTEM_CATEGORY: TemplateCategoryConfig = {
  id: 'system',
  label: 'Umumiy Summalar va Sanalar (System)',
  iconName: 'Calendar',
  items: [
    {
      tag: '{{total_stolen_amount}}',
      rawKey: 'total_stolen_amount',
      label: 'Jami zarar miqdori (raqamda)',
      modelName: 'System',
      sampleValue: '5 000 000',
    },
    {
      tag: '{{total_stolen_amount_words}}',
      rawKey: 'total_stolen_amount_words',
      label: 'Jami zarar miqdori (so‘z bilan)',
      modelName: 'System',
      sampleValue: 'besh million so‘m',
    },
    {
      tag: '{{current_date}}',
      rawKey: 'current_date',
      label: 'Bugungi sana (DD.MM.YYYY)',
      modelName: 'System',
      sampleValue: '03.12.2026',
    },
    {
      tag: '{{current_date_text}}',
      rawKey: 'current_date_text',
      label: 'Bugungi sana (so‘z bilan)',
      modelName: 'System',
      sampleValue: '«03» dekabr 2026 yil',
    },
    {
      tag: '{{current_year}}',
      rawKey: 'current_year',
      label: 'Joriy yil (YYYY)',
      modelName: 'System',
      sampleValue: '2026',
    },
  ],
};

// ============================================================================
// UNIVERSAL_SINGLE (1-tur: Ariza + Aniqlangan jinoyat uchun umumiy)
// ============================================================================
const UNIVERSAL_RECORD_CATEGORY: TemplateCategoryConfig = {
  id: 'record',
  label: 'Umumiy Rekvizitlar (Ariza & Jinoyat uchun yagona)',
  iconName: 'FileText',
  items: [
    {
      tag: '{{record.number}}',
      rawKey: 'record.number',
      label: 'Ariza yoki Jinoyat ishi raqami (record.number)',
      modelName: 'Record',
      sampleValue: 'E-54012 / 180012-2026',
    },
    {
      tag: '{{record.date}}',
      rawKey: 'record.date',
      label: 'Qayd sanasi so‘z bilan (record.date)',
      modelName: 'Record',
      sampleValue: '«28» noyabr 2026 yil',
    },
    {
      tag: '{{record.date_short}}',
      rawKey: 'record.date_short',
      label: 'Qayd sanasi qisqa (record.date_short)',
      modelName: 'Record',
      sampleValue: '28.11.2026',
    },
    {
      tag: '{{record.district_name}}',
      rawKey: 'record.district_name',
      label: 'Hudud / Tuman nomi (record.district_name)',
      modelName: 'Record',
      sampleValue: 'Qarshi shahri',
    },
    {
      tag: '{{record.neighborhood_name}}',
      rawKey: 'record.neighborhood_name',
      label: 'Mahalla nomi (record.neighborhood_name)',
      modelName: 'Record',
      sampleValue: 'Mustaqillik MFY',
    },
    {
      tag: '{{record.person_name}}',
      rawKey: 'record.person_name',
      label: 'Asosiy shaxs F.I.Sh. (arizachi yoki gumonlanuvchi)',
      modelName: 'Record',
      sampleValue: 'Ergashev Sanjar To‘g‘aymurodovich',
    },
    {
      tag: '{{record.person_address}}',
      rawKey: 'record.person_address',
      label: 'Shaxs yashash manzili (record.person_address)',
      modelName: 'Record',
      sampleValue: 'Qarshi shahri, Mustaqillik MFY, 12-uy',
    },
    {
      tag: '{{record.crime_article}}',
      rawKey: 'record.crime_article',
      label: 'JK moddasi (record.crime_article)',
      modelName: 'Record',
      sampleValue: '168-modda 3-qismi v-bandi',
    },
    {
      tag: '{{record.crime_method}}',
      rawKey: 'record.crime_method',
      label: 'Sodir etish usuli (record.crime_method)',
      modelName: 'Record',
      sampleValue: 'Onlayn savdo',
    },
    {
      tag: '{{record.damage_amount}}',
      rawKey: 'record.damage_amount',
      label: 'Moddiy zarar miqdori (record.damage_amount)',
      modelName: 'Record',
      sampleValue: '3 956 000',
    },
    {
      tag: '{{record.damage_amount_words}}',
      rawKey: 'record.damage_amount_words',
      label: 'Moddiy zarar so‘z bilan (record.damage_amount_words)',
      modelName: 'Record',
      sampleValue: 'uch million to‘qqiz yuz ellik olti ming so‘m',
    },
    {
      tag: '{{record.description}}',
      rawKey: 'record.description',
      label: 'Fabula / Voqea mazmuni (record.description)',
      modelName: 'Record',
      sampleValue: 'Fuqaro Telegram orqali kiyim-kechak buyurtma qilib...',
    },
    {
      tag: '{{record.status}}',
      rawKey: 'record.status',
      label: 'Holati (record.status)',
      modelName: 'Record',
      sampleValue: 'Tergovda',
    },
    {
      tag: '{{record.investigator_name}}',
      rawKey: 'record.investigator_name',
      label: 'Mas’ul xodim / Tergovchi (record.investigator_name)',
      modelName: 'Record',
      sampleValue: 'S.Po‘latov',
    },
  ],
};

// ============================================================================
// DETECTED_CRIME_SINGLE (3-tur: Aniqlangan jinoyat — 1 talik)
// ============================================================================
const DETECTED_CRIME_SINGLE_CATEGORIES: TemplateCategoryConfig[] = [
  {
    id: 'detected_crime',
    label: 'Aniqlangan Jinoyat (DetectedCrime)',
    iconName: 'ShieldAlert',
    items: [
      {
        tag: '{{detected_crime.case_number}}',
        rawKey: 'detected_crime.case_number',
        label: 'Jinoyat ishi raqami (case_number)',
        modelName: 'DetectedCrime',
        sampleValue: '180012/2026-14',
      },
      {
        tag: '{{detected_crime.kusp_number}}',
        rawKey: 'detected_crime.kusp_number',
        label: 'Shakl-1 / KUSP raqami (kusp_number)',
        modelName: 'DetectedCrime',
        sampleValue: 'KUSP-4412',
      },
      {
        tag: '{{detected_crime.external_stat_id}}',
        rawKey: 'detected_crime.external_stat_id',
        label: '1-Shakl Stat ID (external_stat_id)',
        modelName: 'DetectedCrime',
        sampleValue: '5877663',
      },
      {
        tag: '{{detected_crime.report_number}}',
        rawKey: 'detected_crime.report_number',
        label: 'Bildirgi / Raport raqami (report_number)',
        modelName: 'DetectedCrime',
        sampleValue: '24/118',
      },
      {
        tag: '{{detected_crime.detected_at}}',
        rawKey: 'detected_crime.detected_at',
        label: 'Aniqlangan sana (so‘z bilan)',
        modelName: 'DetectedCrime',
        sampleValue: '«02» dekabr 2026 yil',
      },
      {
        tag: '{{detected_crime.committed_at_short}}',
        rawKey: 'detected_crime.committed_at_short',
        label: 'Sodir etilgan sana (DD.MM.YYYY)',
        modelName: 'DetectedCrime',
        sampleValue: '16.11.2026',
      },
      {
        tag: '{{detected_crime.title}}',
        rawKey: 'detected_crime.title',
        label: 'Sarlavha (title)',
        modelName: 'DetectedCrime',
        sampleValue: 'Telegram orqali onlayn savdo firibgarligi',
      },
      {
        tag: '{{detected_crime.fabula}}',
        rawKey: 'detected_crime.fabula',
        label: 'Jinoyat fabulasi (fabula)',
        modelName: 'DetectedCrime',
        sampleValue: 'Fuqaro Instagram orqali kiyim buyurtma qilib...',
      },
      {
        tag: '{{detected_crime.qualification_type}}',
        rawKey: 'detected_crime.qualification_type',
        label: 'Huquqiy malaka turi (qualification_type)',
        modelName: 'DetectedCrime',
        sampleValue: 'Jinoyat ishi (JK)',
      },
      {
        tag: '{{detected_crime.platform}}',
        rawKey: 'detected_crime.platform',
        label: 'Platforma / Tarmoq (platform)',
        modelName: 'DetectedCrime',
        sampleValue: 'Telegram / Instagram',
      },
      {
        tag: '{{detected_crime.channel_or_source_url}}',
        rawKey: 'detected_crime.channel_or_source_url',
        label: 'Kanal yoki manba havolasi (URL)',
        modelName: 'DetectedCrime',
        sampleValue: 'https://t.me/fake_shop',
      },
      {
        tag: '{{detected_crime.estimated_damage}}',
        rawKey: 'detected_crime.estimated_damage',
        label: 'Moddiy zarar miqdori (estimated_damage)',
        modelName: 'DetectedCrime',
        sampleValue: '3 956 000',
      },
      {
        tag: '{{detected_crime.estimated_damage_words}}',
        rawKey: 'detected_crime.estimated_damage_words',
        label: 'Moddiy zarar so‘z bilan',
        modelName: 'DetectedCrime',
        sampleValue: 'uch million to‘qqiz yuz ellik olti ming so‘m',
      },
      {
        tag: '{{detected_crime.is_solved}}',
        rawKey: 'detected_crime.is_solved',
        label: 'Fosh etilganlik holati (is_solved)',
        modelName: 'DetectedCrime',
        sampleValue: 'Fosh etilgan',
      },
      {
        tag: '{{detected_crime.note_column}}',
        rawKey: 'detected_crime.note_column',
        label: 'Yig‘ma izoh (Usuli + Gumondor)',
        modelName: 'DetectedCrime',
        sampleValue: 'Usuli: Onlayn savdo  Gumondor: Qamashi t. yashovchi...',
      },
    ],
  },
  {
    id: 'investigator',
    label: 'Tergov Organi va Tergovchi',
    iconName: 'Building2',
    items: [
      {
        tag: '{{investigating_organ.name}}',
        rawKey: 'investigating_organ.name',
        label: 'Tergov organi nomi (investigating_organ.name)',
        modelName: 'InvestigatingOrgan',
        sampleValue: 'Qarshi shahar IIO FMB ҳuzuridagi TB',
      },
      {
        tag: '{{investigator.full_name}}',
        rawKey: 'investigator.full_name',
        label: 'Tergovchi / Surishtiruvchi F.I.Sh.',
        modelName: 'Investigator',
        sampleValue: 'Po‘latov Sardor',
      },
      {
        tag: '{{investigator.position_and_rank}}',
        rawKey: 'investigator.position_and_rank',
        label: 'Tergovchi lavozimi va unvoni',
        modelName: 'Investigator',
        sampleValue: 'Katta tergovchi kapitan',
      },
      {
        tag: '{{detection_source.name}}',
        rawKey: 'detection_source.name',
        label: 'Aniqlash manbasi (detection_source.name)',
        modelName: 'DetectionSource',
        sampleValue: 'Tezkor kiber-monitoring',
      },
    ],
  },
  {
    id: 'dc_loops',
    label: 'Gumonlanuvchilar va Dalillar Sikllari',
    iconName: 'Layers',
    items: [
      {
        tag: '{{suspects_summary}}',
        rawKey: 'suspects_summary',
        label: 'Barcha gumonlanuvchilar qisqa matni',
        modelName: 'Suspect',
        sampleValue: 'Qamashi tumani Mustaqillik MFYda yashovchi 20.02.2005 y.t. Tufliyev Q.Sh.',
      },
      {
        tag: '{{#suspects}}{{index}}. {{full_name}} ({{birth_date_short}} y.t., {{address}}) — {{role_in_crime}}, {{detention_status}}\n{{/suspects}}',
        rawKey: '#suspects',
        label: 'Gumonlanuvchilar ro‘yxati sikli (suspects)',
        modelName: 'Suspect',
        sampleValue: '1. Tufliyev Quvonchbek (20.02.2005 y.t.) — Ijrochi, Ushlangan',
      },
      {
        tag: '{{#evidences}}{{index}}. {{evidence_type}}: {{title}} ({{identifier_value}})\n{{/evidences}}',
        rawKey: '#evidences',
        label: 'Ashyoviy dalillar ro‘yxati sikli (evidences)',
        modelName: 'Evidence',
        sampleValue: '1. Telefon apparati: Redmi Note 13 (IMEI: 864123...)',
      },
      {
        tag: '{{#measures}}{{index}}. {{title}} ({{date}})\n{{/measures}}',
        rawKey: '#measures',
        label: 'Ko‘rilgan choralar sikli (measures)',
        modelName: 'Measure',
        sampleValue: '1. Karta muzlatildi (02.12.2026)',
      },
    ],
  },
];

// ============================================================================
// APPLICATION_BULK (5-tur: Bir nechta arizalar uchun yig'ma hisobot)
// ============================================================================
const APPLICATION_BULK_CATEGORIES: TemplateCategoryConfig[] = [
  {
    id: 'bulk_summary',
    label: 'Yig‘ma Statistika va Sarlavha (Summary)',
    iconName: 'Calendar',
    items: [
      {
        tag: '{{report_title}}',
        rawKey: 'report_title',
        label: 'Hisobot sarlavhasi (report_title)',
        modelName: 'Summary',
        sampleValue: 'AXBOROT TEXNOLOGIYALARI ORQALI SODIR ETILGAN JINOYAT BO‘YICHA MUROJAATLAR',
      },
      {
        tag: '{{report_date}}',
        rawKey: 'report_date',
        label: 'Hisobot sanasi (DD.MM.YYYY)',
        modelName: 'Summary',
        sampleValue: '28.11.2026',
      },
      {
        tag: '{{summary.total_count}}',
        rawKey: 'summary.total_count',
        label: 'Jami murojaatlar soni (summary.total_count)',
        modelName: 'Summary',
        sampleValue: '26',
      },
      {
        tag: '{{summary.total_amount}}',
        rawKey: 'summary.total_amount',
        label: 'Jami moddiy zarar summasi (raqamda)',
        modelName: 'Summary',
        sampleValue: '64 250 000',
      },
      {
        tag: '{{summary.criminal_count}}',
        rawKey: 'summary.criminal_count',
        label: 'Jinoyat alomati bor (168/169-m.) murojaatlar soni',
        modelName: 'Summary',
        sampleValue: '17',
      },
      {
        tag: '{{summary.non_criminal_count}}',
        rawKey: 'summary.non_criminal_count',
        label: 'Jinoyat holati mavjud bo‘lmagan / Takroriylar soni',
        modelName: 'Summary',
        sampleValue: '9',
      },
      {
        tag: '{{summary.methods_breakdown_text}}',
        rawKey: 'summary.methods_breakdown_text',
        label: 'Usullar kesimi ro‘yxati (qator-baqator)',
        modelName: 'Summary',
        sampleValue: 'Pul ko‘paytirish – 5 ta\nOnlayn savdo – 5 ta',
      },
      {
        tag: '{{summary.non_criminal_breakdown_text}}',
        rawKey: 'summary.non_criminal_breakdown_text',
        label: 'Jinoyat alomati yo‘q / Takroriy kesimi',
        modelName: 'Summary',
        sampleValue: 'Takroriy – 3 ta\nDublikat – 1 ta',
      },
      {
        tag: '{{summary.districts_breakdown_inline}}',
        rawKey: 'summary.districts_breakdown_inline',
        label: 'Tumanlar kesimi (1 qatorda)',
        modelName: 'Summary',
        sampleValue: 'Qarshi shahri – 4 ta, Koson tumani – 3 ta',
      },
    ],
  },
  {
    id: 'bulk_district_loop',
    label: 'Tumanlar Kesimida Guruhlash Bloki (by_district)',
    iconName: 'Building2',
    items: [
      {
        tag: '{{#by_district}}\n{{district_name_upper}} – {{count}} ta.\n{{#items}}\n{{application_number}}. {{description}}\nModdiy zarar: {{damage_display}}\nSodir etish usuli: {{crime_method}}\nKasbi: {{occupation}}\nIsh joyi: {{workplace}}\nIzoh: {{officer_notes}}\nTarg‘ibot: {{awareness_status}}\n{{/items}}\n{{/by_district}}',
        rawKey: 'by_district',
        label: 'Tayyor tumanlar kesimi shablon bloki (1-bosishda kiritish)',
        modelName: 'ByDistrict',
        description: 'reports/Мурожаатлар.docx kabi tumanlar bo‘yicha guruhlangan to‘liq blok',
        sampleValue: 'QARSHI SHAHRIDA – 4 ta. E-54012...',
      },
      {
        tag: '{{district_name_upper}}',
        rawKey: 'district_name_upper',
        label: 'Tuman nomi katta harflarda (by_district ichida)',
        modelName: 'ByDistrict',
        sampleValue: 'QARSHI SHAHRI',
      },
      {
        tag: '{{count}}',
        rawKey: 'count',
        label: 'Tumandagi arizalar soni (by_district ichida)',
        modelName: 'ByDistrict',
        sampleValue: '4',
      },
    ],
  },
  {
    id: 'bulk_items_loop',
    label: 'Arizalar Jadvali / Ro‘yxati Sikli (items)',
    iconName: 'Layers',
    items: [
      {
        tag: '{{#items}}...{{/items}}',
        rawKey: '#items',
        label: 'Jadval qatorini takrorlash tegi (1-katakka {{#items}}, oxirgisiga {{/items}})',
        modelName: 'ApplicationItem',
        sampleValue: '{{#items}} {{index}} | {{application_number}} ... {{/items}}',
      },
      {
        tag: '{{index}}',
        rawKey: 'index',
        label: 'Tartib raqami (T/r)',
        modelName: 'ApplicationItem',
        sampleValue: '1',
      },
      {
        tag: '{{application_number}}',
        rawKey: 'application_number',
        label: 'Ariza raqami',
        modelName: 'ApplicationItem',
        sampleValue: 'E-54012',
      },
      {
        tag: '{{district_name}}',
        rawKey: 'district_name',
        label: 'Tuman / Shahar nomi',
        modelName: 'ApplicationItem',
        sampleValue: 'Qarshi shahri',
      },
      {
        tag: '{{citizen_full_name}}',
        rawKey: 'citizen_full_name',
        label: 'Arizachi F.I.Sh.',
        modelName: 'ApplicationItem',
        sampleValue: 'Xayrullayev Asilbek',
      },
      {
        tag: '{{damage_display}}',
        rawKey: 'damage_display',
        label: 'Moddiy zarar (summa yoki "yo‘q")',
        modelName: 'ApplicationItem',
        sampleValue: '10 000 000 so‘m',
      },
      {
        tag: '{{crime_article}}',
        rawKey: 'crime_article',
        label: 'JK moddasi',
        modelName: 'ApplicationItem',
        sampleValue: '168-modda',
      },
      {
        tag: '{{crime_method}}',
        rawKey: 'crime_method',
        label: 'Sodir etish usuli',
        modelName: 'ApplicationItem',
        sampleValue: 'Pul ko‘paytirish',
      },
      {
        tag: '{{occupation}}',
        rawKey: 'occupation',
        label: 'Kasbi',
        modelName: 'ApplicationItem',
        sampleValue: 'Uy bekasi',
      },
      {
        tag: '{{workplace}}',
        rawKey: 'workplace',
        label: 'Ish joyi',
        modelName: 'ApplicationItem',
        sampleValue: 'Ta’lim tashkiloti',
      },
      {
        tag: '{{description}}',
        rawKey: 'description',
        label: 'Ariza fabulasi / mazmuni',
        modelName: 'ApplicationItem',
        sampleValue: '2026 yil 28 noyabr kuni tushган xabarga ko‘ra...',
      },
      {
        tag: '{{officer_notes}}',
        rawKey: 'officer_notes',
        label: 'Xodim izohi',
        modelName: 'ApplicationItem',
        sampleValue: 'Telegram orqali treding hisob ochib...',
      },
      {
        tag: '{{awareness_status}}',
        rawKey: 'awareness_status',
        label: 'Targ‘ibot holati',
        modelName: 'ApplicationItem',
        sampleValue: 'Onlayn targ‘ibot tanishgan',
      },
    ],
  },
];

// ============================================================================
// DETECTED_CRIME_BULK (4-tur: Bir nechta aniqlangan jinoyatlar tahlili)
// ============================================================================
const DETECTED_CRIME_BULK_CATEGORIES: TemplateCategoryConfig[] = [
  {
    id: 'dc_bulk_summary',
    label: 'Jinoyat Tahlili Yig‘ma Statistikasi (Summary)',
    iconName: 'Calendar',
    items: [
      {
        tag: '{{report_title}}',
        rawKey: 'report_title',
        label: 'Hisobot sarlavhasi',
        modelName: 'Summary',
        sampleValue: 'AXBOROT TEXNOLOGIYALARI ORQALI SODIR ETILGAN JINOYATLAR',
      },
      {
        tag: '{{summary.total_count}}',
        rawKey: 'summary.total_count',
        label: 'Jami jinoyatlar soni',
        modelName: 'Summary',
        sampleValue: '27',
      },
      {
        tag: '{{summary.total_damage}}',
        rawKey: 'summary.total_damage',
        label: 'Jami moddiy zarar summasi',
        modelName: 'Summary',
        sampleValue: '85 400 000',
      },
      {
        tag: '{{summary.solved_count}}',
        rawKey: 'summary.solved_count',
        label: 'Fosh etilgan jinoyatlar soni',
        modelName: 'Summary',
        sampleValue: '12',
      },
      {
        tag: '{{summary.theft_count}}',
        rawKey: 'summary.theft_count',
        label: 'O‘g‘rilik (JK 169-m.) soni',
        modelName: 'Summary',
        sampleValue: '5',
      },
      {
        tag: '{{summary.theft_districts_inline}}',
        rawKey: 'summary.theft_districts_inline',
        label: 'O‘g‘rilik tumanlar kesimida',
        modelName: 'Summary',
        sampleValue: 'Shahrisabz t.- 1ta, Kasbi t.- 1ta',
      },
      {
        tag: '{{summary.theft_methods_inline}}',
        rawKey: 'summary.theft_methods_inline',
        label: 'O‘g‘rilik usullari kesimi',
        modelName: 'Summary',
        sampleValue: 'Krospay-5 ta',
      },
      {
        tag: '{{summary.fraud_count}}',
        rawKey: 'summary.fraud_count',
        label: 'Firibgarlik (JK 168-m.) soni',
        modelName: 'Summary',
        sampleValue: '21',
      },
      {
        tag: '{{summary.fraud_districts_inline}}',
        rawKey: 'summary.fraud_districts_inline',
        label: 'Firibgarlik tumanlar kesimida',
        modelName: 'Summary',
        sampleValue: 'Qarshi sh.- 4ta, Qamashi t.- 2ta',
      },
      {
        tag: '{{summary.fraud_methods_lines}}',
        rawKey: 'summary.fraud_methods_lines',
        label: 'Firibgarlik usullari ro‘yxati',
        modelName: 'Summary',
        sampleValue: 'Onlayn savdo-6 ta,\nPul ko‘paytirish-4 ta.',
      },
      {
        tag: '{{#summary.by_crime_group}}{{title}} – {{count}} ta ({{districts_inline}})\nUsullari: {{methods_inline}}.\n{{/summary.by_crime_group}}',
        rawKey: 'summary.by_crime_group',
        label: 'Tayyor moddalar va usullar bloki (by_crime_group)',
        modelName: 'Summary',
        sampleValue: 'Firibgarlik – 21 ta (Qarshi sh.- 4ta...)',
      },
    ],
  },
  {
    id: 'dc_bulk_table',
    label: 'Jinoyatlar Jadvali Sikli (items)',
    iconName: 'Layers',
    items: [
      {
        tag: '{{#items}}...{{/items}}',
        rawKey: '#items',
        label: 'Jadval qatorini takrorlash (1-katakда {{#items}}{{index}}, oxirgisida {{/items}})',
        modelName: 'DetectedCrimeItem',
        sampleValue:
          '{{#items}}{{index}} | {{district_name}} | {{full_article}} | {{fabula}} | {{note_column}}{{/items}}',
      },
      {
        tag: '{{index}}',
        rawKey: 'index',
        label: 'T/r (Tartib raqami)',
        modelName: 'DetectedCrimeItem',
        sampleValue: '1',
      },
      {
        tag: '{{district_name}}',
        rawKey: 'district_name',
        label: 'Hudud nomi',
        modelName: 'DetectedCrimeItem',
        sampleValue: 'Shahrisabz tumani',
      },
      {
        tag: '{{full_article}}',
        rawKey: 'full_article',
        label: 'JK moddasi, qismi va bandi',
        modelName: 'DetectedCrimeItem',
        sampleValue: '168-modda 3-qismi v-bandi',
      },
      {
        tag: '{{fabula}}',
        rawKey: 'fabula',
        label: 'Jinoyat fabulasi',
        modelName: 'DetectedCrimeItem',
        sampleValue: 'Shahrisabz tumani Xitoy MFYda yashovchi...',
      },
      {
        tag: '{{note_column}}',
        rawKey: 'note_column',
        label: 'Izoh ustuni (Usuli + Gumondor)',
        modelName: 'DetectedCrimeItem',
        sampleValue: 'Usuli: Onlayn savdo  Gumondor: Tufliyev Q.',
      },
      {
        tag: '{{case_number}}',
        rawKey: 'case_number',
        label: 'Jinoyat ishi / KUSP raqami',
        modelName: 'DetectedCrimeItem',
        sampleValue: '180012/2026-14',
      },
      {
        tag: '{{estimated_damage}}',
        rawKey: 'estimated_damage',
        label: 'Moddiy zarar miqdori',
        modelName: 'DetectedCrimeItem',
        sampleValue: '3 956 000',
      },
      {
        tag: '{{investigator_name}}',
        rawKey: 'investigator_name',
        label: 'Tergovchi F.I.Sh.',
        modelName: 'DetectedCrimeItem',
        sampleValue: 'S.Po‘latov',
      },
    ],
  },
];

export const TEMPLATE_VARIABLES_DICTIONARY: TemplateCategoryConfig[] = [
  CITIZEN_CATEGORY,
  APPLICATION_CATEGORY,
  CRIME_CATEGORY,
  DISTRICT_CATEGORY,
  VICTIM_CARD_CATEGORY,
  FRAUD_CARD_CATEGORY,
  DEFAULT_SUSPECT_CATEGORY,
  TRANSFER_SINGLE_CATEGORY,
  TRANSFERS_LOOP_CATEGORY,
  CUSTOM_FIELDS_CATEGORY,
  OFFICER_AND_HEAD_CATEGORY,
  SYSTEM_CATEGORY,
];

export function getVariablesDictionaryForScope(
  scope?: TemplateScope | string | null,
  customSuspectItems: TemplateVariableItem[] = [],
): TemplateCategoryConfig[] {
  const suspectCategory: TemplateCategoryConfig =
    customSuspectItems.length > 0
      ? { ...DEFAULT_SUSPECT_CATEGORY, items: customSuspectItems }
      : DEFAULT_SUSPECT_CATEGORY;

  switch (scope) {
    case TemplateScope.UNIVERSAL_SINGLE:
      return [
        UNIVERSAL_RECORD_CATEGORY,
        CRIME_CATEGORY,
        DISTRICT_CATEGORY,
        suspectCategory,
        OFFICER_AND_HEAD_CATEGORY,
        SYSTEM_CATEGORY,
      ];

    case TemplateScope.DETECTED_CRIME_SINGLE:
      return [
        ...DETECTED_CRIME_SINGLE_CATEGORIES,
        CRIME_CATEGORY,
        DISTRICT_CATEGORY,
        suspectCategory,
        OFFICER_AND_HEAD_CATEGORY,
        SYSTEM_CATEGORY,
      ];

    case TemplateScope.APPLICATION_BULK:
      return [...APPLICATION_BULK_CATEGORIES, OFFICER_AND_HEAD_CATEGORY];

    case TemplateScope.DETECTED_CRIME_BULK:
      return [...DETECTED_CRIME_BULK_CATEGORIES, OFFICER_AND_HEAD_CATEGORY];

    case TemplateScope.APPLICATION_SINGLE:
    default:
      return [
        CITIZEN_CATEGORY,
        APPLICATION_CATEGORY,
        CRIME_CATEGORY,
        DISTRICT_CATEGORY,
        VICTIM_CARD_CATEGORY,
        FRAUD_CARD_CATEGORY,
        suspectCategory,
        TRANSFER_SINGLE_CATEGORY,
        TRANSFERS_LOOP_CATEGORY,
        CUSTOM_FIELDS_CATEGORY,
        OFFICER_AND_HEAD_CATEGORY,
        SYSTEM_CATEGORY,
      ];
  }
}
