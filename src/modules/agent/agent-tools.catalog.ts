export interface AgentToolParamSpec {
  name: string;
  type: 'string' | 'uuid' | 'number' | 'boolean';
  required?: boolean;
  description: string;
}

export interface AgentToolSpec {
  id: string;
  method: 'GET';
  path: string;
  description: string;
  chaining_hint?: string;
  params: AgentToolParamSpec[];
}

export const AGENT_REFERENCE_TYPES = [
  'districts',
  'neighborhoods',
  'regions',
  'crimes',
  'crime-methods',
  'statuses',
  'sources',
  'banks',
  'payment-providers',
  'transfer-channels',
  'occupations',
  'workplaces',
  'investigators',
  'organs',
] as const;

export type AgentReferenceType = (typeof AGENT_REFERENCE_TYPES)[number];

/**
 * Self-describing read-only tool catalog exposed at `GET /api/agent/tools`.
 * Enables `applications-agent.exe` to chain lookups (e.g. resolve district/crime/citizen IDs first,
 * then filter applications/transfers/criminal-cases with exact foreign keys).
 */
export const AGENT_TOOLS_CATALOG: ReadonlyArray<AgentToolSpec> = [
  {
    id: 'daily_brief',
    method: 'GET',
    path: '/agent/daily-brief',
    description:
      'Bugungi to‘liq operativ xulosa: arizalar, qo‘zg‘atilgan va aniqlangan jinoyatlar, shubhali kartalar, SLA va SUPER_ADMIN uchun audit holati.',
    params: [],
  },
  {
    id: 'topic_brief',
    method: 'GET',
    path: '/agent/topic-brief',
    description:
      'Mavzu yoki jinoyat usuli (APK, online savdo, Telegram va b.) bo‘yicha arizalar, jabrlangan fuqarolar, qo‘zg‘atilgan va aniqlangan jinoyatlar kross-tahlili.',
    params: [
      {
        name: 'topic',
        type: 'string',
        required: true,
        description: 'Mavzu yoki usul (APK, online savdo va b.)',
      },
      { name: 'period', type: 'string', description: 'today | week | month | year | all' },
    ],
  },
  {
    id: 'lookup_reference',
    method: 'GET',
    path: '/agent/references/:type',
    description:
      'Ma’lumotnoma ID sini aniqlashtirish (districts, neighborhoods, regions, crimes, crime-methods, statuses, sources, banks, payment-providers, transfer-channels, occupations, workplaces, investigators, organs).',
    chaining_hint:
      'Boshqa findAll so‘rovlariga district_id, crime_id, provider_id, bank_id yoki status_id berishdan oldin shu tool orqali aniq UUID ni toping.',
    params: [
      { name: 'type', type: 'string', required: true, description: 'Ma’lumotnoma turi' },
      { name: 'search', type: 'string', description: 'Nomi yoki modda bo‘yicha qidiruv' },
      { name: 'district_id', type: 'uuid', description: 'Mahalla qidirishda tuman ID si' },
      { name: 'crime_id', type: 'uuid', description: 'Usul qidirishda modda ID si' },
    ],
  },
  {
    id: 'list_applications',
    method: 'GET',
    path: '/agent/applications',
    description:
      'Arizalar ro‘yxatini boy filtrlar (hudud, fuqaro, karta, modda, summa, sana, SLA, J/I) bilan qidirish.',
    chaining_hint:
      'Avval lookup_reference yoki list_citizens/list_cards orqali ID larni aniqlashtirib keyin chaqiring.',
    params: [
      { name: 'search', type: 'string', description: 'Ariza raqami, fabula yoki fuqaro ismi' },
      { name: 'district_id', type: 'uuid', description: 'Tuman ID si' },
      { name: 'citizen_id', type: 'uuid', description: 'Arizachi fuqaro ID si' },
      { name: 'card_id', type: 'uuid', description: 'Ishtirok etgan karta ID si' },
      { name: 'card_number', type: 'string', description: 'Karta raqami (to‘liq yoki qisman)' },
      { name: 'phone', type: 'string', description: 'Telefon raqami' },
      { name: 'crime_id', type: 'uuid', description: 'JK moddasi ID si' },
      { name: 'crime_method_id', type: 'uuid', description: 'Sodir etish usuli ID si' },
      { name: 'status_id', type: 'uuid', description: 'Ariza statusi ID si' },
      { name: 'source_id', type: 'uuid', description: 'Murojaat manbasi ID si' },
      {
        name: 'provider_id',
        type: 'uuid',
        description: 'To‘lov provayderi ID si (Click, Payme...)',
      },
      { name: 'bank_id', type: 'uuid', description: 'Bank ID si' },
      { name: 'min_loss', type: 'number', description: 'Minimal zarar (so‘m)' },
      { name: 'max_loss', type: 'number', description: 'Maksimal zarar (so‘m)' },
      { name: 'date_from', type: 'string', description: 'Boshlang‘ich sana (YYYY-MM-DD)' },
      { name: 'date_to', type: 'string', description: 'Tugash sanasi (YYYY-MM-DD)' },
      { name: 'sla_filter', type: 'string', description: 'overdue | due_24h | due_72h | active' },
      { name: 'has_criminal_case', type: 'boolean', description: 'Jinoyat ishi bog‘langanmi' },
      {
        name: 'unresolved_only',
        type: 'boolean',
        description: 'Faqat hali hal qilinmagan arizalar',
      },
      { name: 'limit', type: 'number', description: 'Natijalar soni (1–25)' },
    ],
  },
  {
    id: 'get_application',
    method: 'GET',
    path: '/agent/applications/:id',
    description:
      'Bitta arizaning to‘liq tafsilotlari (fuqaro, o‘tkazmalar, kartalar, bog‘liqliklar).',
    params: [{ name: 'id', type: 'uuid', required: true, description: 'Ariza UUID si' }],
  },
  {
    id: 'list_citizens',
    method: 'GET',
    path: '/agent/citizens',
    description:
      'Fuqarolarni F.I.SH., pasport, JSHSHIR, telefon, tuman, mahalla, jins, tug‘ilgan yil bo‘yicha qidirish.',
    params: [
      { name: 'search', type: 'string', description: 'F.I.SH., pasport, JSHSHIR yoki telefon' },
      { name: 'district_id', type: 'uuid', description: 'Yashash tumani ID si' },
      { name: 'neighborhood_id', type: 'uuid', description: 'Mahalla ID si' },
      { name: 'gender', type: 'string', description: 'male | female' },
      { name: 'birth_year_from', type: 'number', description: 'Tug‘ilgan yil (dan)' },
      { name: 'birth_year_to', type: 'number', description: 'Tug‘ilgan yil (gacha)' },
      { name: 'occupation_id', type: 'uuid', description: 'Kasb ID si' },
      { name: 'limit', type: 'number', description: 'Natijalar soni (1–25)' },
    ],
  },
  {
    id: 'get_citizen',
    method: 'GET',
    path: '/agent/citizens/:id',
    description:
      'Fuqaroning to‘liq profili, bog‘langan kartalari, telefonlari va 360° dosye xulosasi.',
    params: [{ name: 'id', type: 'uuid', required: true, description: 'Fuqaro UUID si' }],
  },
  {
    id: 'list_cards',
    method: 'GET',
    path: '/agent/cards',
    description:
      'Plastik kartalarni raqam, egasi, bank, fuqaro, karta turi/holati bo‘yicha qidirish.',
    params: [
      { name: 'search', type: 'string', description: 'Karta raqami yoki karta egasi ismi' },
      { name: 'bank_id', type: 'uuid', description: 'Bank ID si' },
      { name: 'citizen_id', type: 'uuid', description: 'Karta egasi (fuqaro) ID si' },
      {
        name: 'card_type',
        type: 'string',
        description: 'UZCARD | HUMO | VISA | MASTERCARD | VIRTUAL',
      },
      { name: 'card_status', type: 'string', description: 'ACTIVE | BLOCKED | EXPIRED | ARRESTED' },
      { name: 'limit', type: 'number', description: 'Natijalar soni (1–25)' },
    ],
  },
  {
    id: 'get_card',
    method: 'GET',
    path: '/agent/cards/:id',
    description: 'Kartaning to‘liq tafsilotlari va 360° dosye statistikasi.',
    params: [{ name: 'id', type: 'uuid', required: true, description: 'Karta UUID si' }],
  },
  {
    id: 'list_transfers',
    method: 'GET',
    path: '/agent/transfers',
    description:
      'Pul o‘tkazmalarini ariza, jo‘natuvchi/qabul qiluvchi karta, provayder, bank, summa va sana bo‘yicha qidirish.',
    params: [
      { name: 'application_id', type: 'uuid', description: 'Ariza ID si' },
      { name: 'sender_card_id', type: 'uuid', description: 'Jo‘natuvchi karta ID si' },
      {
        name: 'receiver_card_id',
        type: 'uuid',
        description: 'Qabul qiluvchi (firibgar) karta ID si',
      },
      {
        name: 'card_number',
        type: 'string',
        description: 'Jo‘natuvchi yoki qabul qiluvchi karta raqami',
      },
      { name: 'provider_id', type: 'uuid', description: 'To‘lov provayderi ID si' },
      { name: 'bank_id', type: 'uuid', description: 'Bank ID si' },
      {
        name: 'destination_type',
        type: 'string',
        description: 'CARD | CRYPTO | CASH | PLATFORM | BANK_ACCOUNT',
      },
      { name: 'min_amount', type: 'number', description: 'Minimal summa' },
      { name: 'max_amount', type: 'number', description: 'Maksimal summa' },
      { name: 'date_from', type: 'string', description: 'Boshlang‘ich sana (YYYY-MM-DD)' },
      { name: 'date_to', type: 'string', description: 'Tugash sanasi (YYYY-MM-DD)' },
      { name: 'limit', type: 'number', description: 'Natijalar soni (1–25)' },
    ],
  },
  {
    id: 'get_transfer',
    method: 'GET',
    path: '/agent/transfers/:id',
    description: 'Bitta pul o‘tkazmasining to‘liq tafsilotlari (kartalar, provayder, ariza).',
    params: [{ name: 'id', type: 'uuid', required: true, description: 'O‘tkazma UUID si' }],
  },
  {
    id: 'list_criminal_cases',
    method: 'GET',
    path: '/agent/criminal-cases',
    description:
      'Qo‘zg‘atilgan jinoyat ishlarini raqam, tuman, modda, platforma, fosh etilganlik, karta/telefon va zarar bo‘yicha qidirish.',
    params: [
      { name: 'search', type: 'string', description: 'J/I raqami, fabula yoki jabrlanuvchi' },
      { name: 'district_id', type: 'uuid', description: 'Tuman ID si' },
      { name: 'crime_id', type: 'uuid', description: 'JK moddasi ID si' },
      { name: 'crime_method_id', type: 'uuid', description: 'Usul ID si' },
      {
        name: 'platform',
        type: 'string',
        description: 'TELEGRAM | INSTAGRAM | OLX | BANK_APP | SMS_CALL | GAME | WEBSITE',
      },
      {
        name: 'procedural_stage',
        type: 'string',
        description: 'SENT_TO_COURT | TERMINATED | WANTED | IN_INVESTIGATION | SUSPENDED_UNKNOWN',
      },
      { name: 'is_solved', type: 'boolean', description: 'Fosh etilganmi' },
      { name: 'linked_only', type: 'boolean', description: 'Faqat arizaga bog‘langan J/I lar' },
      { name: 'application_id', type: 'uuid', description: 'Bog‘langan ariza ID si' },
      { name: 'card_id', type: 'uuid', description: 'J/I da qatnashgan karta ID si' },
      { name: 'phone_id', type: 'uuid', description: 'J/I da qatnashgan telefon ID si' },
      { name: 'min_damage', type: 'number', description: 'Minimal zarar (so‘m)' },
      { name: 'date_from', type: 'string', description: 'Boshlang‘ich sana (YYYY-MM-DD)' },
      { name: 'date_to', type: 'string', description: 'Tugash sanasi (YYYY-MM-DD)' },
      { name: 'limit', type: 'number', description: 'Natijalar soni (1–25)' },
    ],
  },
  {
    id: 'get_criminal_case',
    method: 'GET',
    path: '/agent/criminal-cases/:id',
    description:
      'Bitta jinoyat ishining to‘liq tafsilotlari (bog‘langan arizalar, kartalar, telefonlar).',
    params: [{ name: 'id', type: 'uuid', required: true, description: 'Jinoyat ishi UUID si' }],
  },
  {
    id: 'list_detected_crimes',
    method: 'GET',
    path: '/agent/detected-crimes',
    description:
      'Aniqlangan jinoyatlarni raqam, tuman, modda, status, tergovchi va organ bo‘yicha qidirish.',
    params: [
      { name: 'search', type: 'string', description: 'Sarlavha, KUSP, bildirgi yoki ish raqami' },
      { name: 'district_id', type: 'uuid', description: 'Tuman ID si' },
      { name: 'crime_id', type: 'uuid', description: 'JK moddasi ID si' },
      { name: 'status_id', type: 'uuid', description: 'Status ID si' },
      { name: 'investigator_id', type: 'uuid', description: 'Tergovchi ID si' },
      { name: 'organ_id', type: 'uuid', description: 'Tergov organi ID si' },
      { name: 'date_from', type: 'string', description: 'Boshlang‘ich sana (YYYY-MM-DD)' },
      { name: 'date_to', type: 'string', description: 'Tugash sanasi (YYYY-MM-DD)' },
      { name: 'limit', type: 'number', description: 'Natijalar soni (1–25)' },
    ],
  },
  {
    id: 'get_detected_crime',
    method: 'GET',
    path: '/agent/detected-crimes/:id',
    description: 'Aniqlangan jinoyatning to‘liq tafsilotlari.',
    params: [
      { name: 'id', type: 'uuid', required: true, description: 'Aniqlangan jinoyat UUID si' },
    ],
  },
  {
    id: 'list_phones',
    method: 'GET',
    path: '/agent/phones',
    description: 'Telefon raqamlarini raqam, fuqaro yoki mobil operator bo‘yicha qidirish.',
    params: [
      { name: 'search', type: 'string', description: 'Telefon raqami' },
      { name: 'citizen_id', type: 'uuid', description: 'Fuqaro ID si' },
      {
        name: 'operator',
        type: 'string',
        description: 'Operator nomi (Uzmobile, Ucell, Beeline...)',
      },
      { name: 'limit', type: 'number', description: 'Natijalar soni (1–25)' },
    ],
  },
  {
    id: 'get_phone',
    method: 'GET',
    path: '/agent/phones/:id',
    description: 'Telefon raqamining 360° dosyesi.',
    params: [{ name: 'id', type: 'uuid', required: true, description: 'Telefon UUID si' }],
  },
  {
    id: 'list_identifiers',
    method: 'GET',
    path: '/agent/identifiers',
    description: 'Raqamli izlar (Telegram, IP, IMEI, kripto hamyon va h.k.) ro‘yxatini qidirish.',
    params: [
      { name: 'search', type: 'string', description: 'Qiymat bo‘yicha qidiruv' },
      { name: 'citizen_id', type: 'uuid', description: 'Fuqaro ID si' },
      { name: 'type', type: 'string', description: 'Iz turi (telegram, ip, imei, crypto...)' },
      { name: 'limit', type: 'number', description: 'Natijalar soni (1–25)' },
    ],
  },
  {
    id: 'get_identifier',
    method: 'GET',
    path: '/agent/identifiers/:id',
    description: 'Raqamli izning 360° dosyesi.',
    params: [{ name: 'id', type: 'uuid', required: true, description: 'Identifikator UUID si' }],
  },
  {
    id: 'analytics_fraudsters',
    method: 'GET',
    path: '/agent/analytics/fraudsters',
    description:
      'Butun baza (arizalar + jinoyat ishlari + aniqlangan jinoyatlar) bo‘yicha firibgar va dropper obyektlarining (karta, telefon, raqamli iz, fuqaro) xavf reytingi.',
    chaining_hint:
      'Firibgarlar ro‘yxati, eng xavfli dropper kartalar yoki tumanlararo takroriy jinoyatchilar so‘ralganda birinchi bo‘lib chaqiring.',
    params: [
      {
        name: 'entity_type',
        type: 'string',
        description: 'card | phone | identifier | citizen | all',
      },
      { name: 'district_id', type: 'uuid', description: 'Tuman ID si' },
      { name: 'crime_id', type: 'uuid', description: 'JK moddasi ID si' },
      { name: 'period', type: 'string', description: 'today | week | month | year | all' },
      { name: 'min_victims', type: 'number', description: 'Kamida epizod/jabrlanuvchi soni' },
      { name: 'min_amount', type: 'number', description: 'Kamida zarar summasi (UZS)' },
      { name: 'sort_by', type: 'string', description: 'risk | victims | amount | districts' },
      { name: 'page', type: 'number', description: 'Sahifa raqami' },
      { name: 'limit', type: 'number', description: 'Natija soni (1–30)' },
    ],
  },
  {
    id: 'analytics_clusters',
    method: 'GET',
    path: '/agent/analytics/clusters',
    description:
      'Uyushgan firibgar guruhlari (OCG klasterlari): umumiy karta, tranzit o‘tkazma, telefon, fuqaro va jinoyat ishlari orqali birlashgan yashirin guruhlarni aniqlaydi.',
    params: [
      {
        name: 'min_size',
        type: 'number',
        description: 'Guruhdagi minimal obyektlar soni (default 2)',
      },
      { name: 'min_damage', type: 'number', description: 'Minimal umumiy zarar (UZS)' },
      {
        name: 'cross_district_only',
        type: 'boolean',
        description: 'Faqat 2+ tumanga tarqalgan guruhlar',
      },
      { name: 'period', type: 'string', description: 'today | week | month | year | all' },
      { name: 'limit', type: 'number', description: 'Natija soni (1–20)' },
    ],
  },
  {
    id: 'analytics_hidden_links',
    method: 'GET',
    path: '/agent/analytics/hidden-links',
    description:
      'Yashirin bog‘liqliklar: 4 sakrashgacha (BFS) qo‘shni tarmoq, ikki obyekt o‘rtasidagi eng qisqa ko‘prik yo‘l, ham jabrlanuvchi ham dropper koliziyalari va bog‘lanmagan ehtimoliy mosliklar.',
    params: [
      {
        name: 'mode',
        type: 'string',
        description: 'neighbors | shortest_path | cross_role_collisions | probable_matches',
      },
      { name: 'entity_type', type: 'string', description: 'card | citizen | phone | identifier' },
      { name: 'entity_id', type: 'uuid', description: 'Boshlang‘ich obyekt UUID si' },
      { name: 'target_type', type: 'string', description: 'Ikkinchi obyekt turi (shortest_path)' },
      { name: 'target_id', type: 'uuid', description: 'Ikkinchi obyekt UUID si (shortest_path)' },
      { name: 'max_hops', type: 'number', description: 'Maksimal sakrash chuqurligi (1–4)' },
      { name: 'limit', type: 'number', description: 'Natija soni (1–30)' },
    ],
  },
  {
    id: 'analytics_anomalies',
    method: 'GET',
    path: '/agent/analytics/anomalies',
    description:
      'Tizim ko‘rmagan xavf signallari: hudud/usul bo‘yicha keskin portlashlar (2x+), 30 daqiqa ichida tezkor naqdlashtirish, fan-in/smurfing dropper kartalar, dropper kiritilmagan yirik zararlar va dublikat fabulalar.',
    params: [
      { name: 'days', type: 'number', description: 'Tahlil oynasi kunlarda (7–90, default 14)' },
      { name: 'limit', type: 'number', description: 'Har bir kategoriya bo‘yicha limit (1–20)' },
    ],
  },
  {
    id: 'financial_flow_card',
    method: 'GET',
    path: '/agent/financial-flow/card/:cardNumber',
    description:
      '16 xonali karta bo‘yicha moliyaviy oqim (kiruvchi/chiquvchi summa, rol, xavf, bog‘liq arizalar).',
    params: [
      { name: 'cardNumber', type: 'string', required: true, description: '16 xonali karta raqami' },
    ],
  },
  {
    id: 'application_relations',
    method: 'GET',
    path: '/agent/applications/:id/relations',
    description:
      'Ariza bo‘yicha bog‘liq arizalar, aniqlangan jinoyat kesishishlari va takroriy murojaat zanjiri.',
    params: [{ name: 'id', type: 'uuid', required: true, description: 'Ariza UUID si' }],
  },
  {
    id: 'intelligence_radar',
    method: 'GET',
    path: '/agent/intelligence/radar',
    description:
      'Karta, telefon, JSHSHIR, pasport yoki raqamli iz bo‘yicha tezkor koliziya radar tekshiruvi.',
    params: [
      { name: 'card_number', type: 'string', description: 'Karta raqami' },
      { name: 'phone', type: 'string', description: 'Telefon raqami' },
      { name: 'pinfl', type: 'string', description: 'JSHSHIR (14 raqam)' },
      { name: 'passport', type: 'string', description: 'Pasport seriya/raqam' },
      { name: 'identifier', type: 'string', description: 'Telegram/IMEI/IP/kripto' },
    ],
  },
  {
    id: 'district_comparison',
    method: 'GET',
    path: '/agent/reports/district-comparison',
    description:
      'Barcha tumanlar kesimida arizalar, qo‘zg‘atilgan jinoyat ishlari, fosh etish foizi va aniqlangan jinoyatlar qiyosiy tahlili.',
    params: [{ name: 'period', type: 'string', description: 'today | week | month | year | all' }],
  },
  {
    id: 'analytics_breakdowns',
    method: 'GET',
    path: '/agent/analytics/breakdowns',
    description:
      'Jinoyat usullari, muammoli mahallalar, banklar, to‘lov provayderlari, takroriy murojaatchilar, xodimlar fosh etishi va tergovchilar yuklamasi bo‘yicha agregatsiya.',
    params: [
      {
        name: 'kind',
        type: 'string',
        description:
          'crime_methods | neighborhoods | banks | providers | repeat_victims | officers | investigators',
      },
      { name: 'period', type: 'string', description: 'today | week | month | year | all' },
      { name: 'limit', type: 'number', description: 'Natijalar soni (1–25)' },
    ],
  },
  {
    id: 'system_health',
    method: 'GET',
    path: '/agent/system-health',
    description: 'Super Admin uchun PostgreSQL, server xotirasi, uptime va audit faolligi holati.',
    params: [],
  },
  {
    id: 'users_lookup',
    method: 'GET',
    path: '/agent/users/lookup',
    description:
      'Super Admin uchun xodim hisobini ism yoki username bo‘yicha faqat o‘qish qidiruvi.',
    params: [
      { name: 'search', type: 'string', description: 'F.I.SH. yoki username' },
      { name: 'limit', type: 'number', description: 'Natijalar soni (1–10)' },
    ],
  },
];
