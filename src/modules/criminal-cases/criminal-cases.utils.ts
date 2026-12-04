import { normalizeApostrophes } from '../../common/utils/normalization.util';
import { cyrillicToLatinNormalized } from '../../common/utils/uzbek-latin.util';
import type { CardType } from '../applications/transfers/cards/card.entity';
import type {
  CriminalCasePlatform,
  CriminalCaseProceduralStage,
  PreviousCaseNumberEntry,
} from './entities/criminal-case.entity';
import type { CriminalCaseEntityRole } from './entities/criminal-case-card.entity';

export interface ExtractedCardMention {
  cardNumber: string;
  role: CriminalCaseEntityRole;
}

export interface FabulaInsights {
  cards: ExtractedCardMention[];
  cardNumbers: string[];
  phoneNumbers: string[];
  damageAmount: number | null;
  damageCurrency: 'UZS' | 'USD' | 'EUR' | 'RUB';
  platform: CriminalCasePlatform | null;
  crimeMethodCode: string | null;
  appealChannel: '102' | '112' | null;
  appealNumberRaw: string | null;
  victimFullName: string | null;
  victimBirthDate: string | null;
}

/**
 * 16 xonali karta raqamining BIN prefiksidan karta turini aniqlaydi.
 */
export function detectCardTypeFromNumber(cardNumber: string): CardType {
  const digits = (cardNumber || '').replace(/\D/g, '');
  if (digits.startsWith('8600') || digits.startsWith('5614')) return 'UZCARD';
  if (digits.startsWith('9860')) return 'HUMO';
  if (digits.startsWith('6262') || digits.startsWith('62')) return 'UNIONPAY';
  if (digits.startsWith('4')) return 'VISA';
  if (digits.startsWith('5') || digits.startsWith('2')) return 'MASTERCARD';
  return 'OTHER';
}

/**
 * Fabuladan 16 xonali plastik karta raqamlarini kontekst roli (VICTIM / SUSPECT / UNKNOWN) bilan ajratadi.
 */
export function extractCardMentionsWithRole(
  text: string | null | undefined,
): ExtractedCardMention[] {
  if (!text) return [];
  const regex = /(?<!\d)(?:\d[ -]?){15}\d(?!\d)/g;
  const map = new Map<string, CriminalCaseEntityRole>();

  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const digits = match[0].replace(/\D/g, '');
    if (digits.length !== 16 || !/^[345689]/.test(digits)) continue;

    const beforeRaw = text.slice(Math.max(0, match.index - 110), match.index);
    const afterRaw = text.slice(
      match.index + match[0].length,
      Math.min(text.length, match.index + match[0].length + 90),
    );
    const before = normalizeApostrophes(cyrillicToLatinNormalized(beforeRaw)).toLowerCase();
    const after = normalizeApostrophes(cyrillicToLatinNormalized(afterRaw)).toLowerCase();

    let role: CriminalCaseEntityRole = 'UNKNOWN';
    const suspectHint =
      /(noma'lum|notanish|firibgar|gumonlanuvchi|ayblanuvchi|boshqa|o'zga).*?(karta|raqam)|kartasiga|kartaga\s*(o'tkaz|tashla|yubor|pul)|hisobiga\s*(o'tkaz|tashla)/i;
    const victimHint =
      /(o'ziga\s+tegishli|o'zini(?:ng)?\s+nomi|o'zigni\s+nomi|o'z\s+nomi|jabrlanuvchi|arizachi|turmush\s+o'rtog'i|onasi|otasi|qizi|o'g'li|akasi|ukasi|opasi|singlisi).*$/i;
    const afterVictimHint = /(kartasidan|karta(?:si)?dan|hisobidan|raqamli.*kartasidan)/i;
    const afterSuspectHint = /(kartasiga|kartaga|hisobiga|raqamli.*kartasiga)/i;

    if (afterSuspectHint.test(after) || suspectHint.test(before)) {
      role = 'SUSPECT';
    } else if (victimHint.test(before) || afterVictimHint.test(after)) {
      role = 'VICTIM';
    }

    const prev = map.get(digits);
    if (!prev || (prev === 'UNKNOWN' && role !== 'UNKNOWN')) {
      map.set(digits, role);
    }
  }

  return Array.from(map.entries()).map(([cardNumber, role]) => ({ cardNumber, role }));
}

/**
 * Fabuladan 16 xonali plastik karta raqamlarini ajratib oladi.
 */
export function extractCardNumbersFromText(text: string | null | undefined): string[] {
  return extractCardMentionsWithRole(text).map((c) => c.cardNumber);
}

/**
 * Fabuladan O'zbekiston telefon raqamlarini (+998XXXXXXXXX yoki 9 xonali mobil) ajratib,
 * `998XXXXXXXXX` formatiga keltiradi. 16 xonali karta raqamlarining ichidan tasodifan olmaydi.
 */
export function extractPhoneNumbersFromText(text: string | null | undefined): string[] {
  if (!text) return [];
  // Avval 16 xonali karta raqamlarini bo'shliq bilan almashtirib turamiz (ular ichidan 9 xonali qism chiqmasin)
  const sanitized = text.replace(/(?<!\d)(?:\d[ -]?){15}\d(?!\d)/g, ' ');
  const unique = new Set<string>();

  // 1) +998 XX XXX XX XX / 998XXXXXXXXX
  const intlRegex = /(?<!\d)\+?998[\s()-]?(\d{2})[\s()-]?(\d{3})[\s-]?(\d{2})[\s-]?(\d{2})(?!\d)/g;
  let m: RegExpExecArray | null;
  while ((m = intlRegex.exec(sanitized)) !== null) {
    unique.add(`998${m[1]}${m[2]}${m[3]}${m[4]}`);
  }

  // 2) Mahalliy 9 xonali mobil prefiks (90,91,93,94,95,97,98,99,88,77,50,33,20)
  const localRegex =
    /(?<!\d)(90|91|93|94|95|97|98|99|88|77|50|33|20)[\s()-]?(\d{3})[\s-]?(\d{2})[\s-]?(\d{2})(?!\d)/g;
  while ((m = localRegex.exec(sanitized)) !== null) {
    unique.add(`998${m[1]}${m[2]}${m[3]}${m[4]}`);
  }

  return Array.from(unique);
}

/**
 * Fabuladan zarar summasi va valyutasini ishonchli ajratib oladi:
 * - "16 млн. сўм" -> 16_000_000 UZS
 * - "3.641.000 сўм" / "3 641 000 so'm" -> 3_641_000 UZS
 * - "500 минг сўм" -> 500_000 UZS
 * - "2 500 АҚШ доллари" / "2500 $" -> 2500 USD
 */
export function extractDamageFromText(text: string | null | undefined): {
  damageAmount: number | null;
  damageCurrency: 'UZS' | 'USD' | 'EUR' | 'RUB';
} {
  if (!text) return { damageAmount: null, damageCurrency: 'UZS' };

  const latin = normalizeApostrophes(cyrillicToLatinNormalized(text));
  // 16 xonali kartalar va sanalarni (DD.MM.YYYY) zarar sifatida o'qimaslik uchun niqoblaymiz
  const cleaned = latin
    .replace(/(?<!\d)(?:\d[ -]?){15}\d(?!\d)/g, ' ')
    .replace(/\b\d{1,2}\.\d{1,2}\.(?:19|20)\d{2}\b/g, ' ');

  const parseUzNumber = (rawNum: string): number | null => {
    const s = rawNum.trim().replace(/\s+/g, '');
    if (!s) return null;
    // Minglik ajratuvchi sifatida nuqta/vergul: "3.641.000" yoki "1,230,000"
    if (/^\d{1,3}([.,]\d{3})+$/.test(s)) {
      const val = Number(s.replace(/[.,]/g, ''));
      return Number.isFinite(val) ? val : null;
    }
    // O'nlik kasr: "16.5" yoki "1,5" (masalan "1,5 mln so'm")
    const normalized = s.replace(/,/g, '.');
    if (/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
      const val = Number(normalized);
      return Number.isFinite(val) ? val : null;
    }
    // Bir nechta ajratuvchili aralash holat: "1.230.000,50"
    const digitsOnly = s.replace(/[^\d]/g, '');
    if (digitsOnly.length >= 4 && digitsOnly.length <= 13) {
      const val = Number(digitsOnly);
      return Number.isFinite(val) ? val : null;
    }
    return null;
  };

  const candidates: Array<{
    amount: number;
    currency: 'UZS' | 'USD' | 'EUR' | 'RUB';
    score: number;
  }> = [];

  // A) "16 mln 500 ming so'm" / "16.5 mln. so'm" / "500 ming so'm"
  const scaledRegex =
    /(?<!\d)(\d+(?:[.,]\d{1,3})?)\s*(mlrd|milliard|mln|million|ming)\.?\s*(?:(\d+(?:[.,]\d{1,2})?)\s*ming\.?\s*)?(so'm|sum|aqsh\s*dollari|dollar|usd|\$|yevro|evro|eur|rubl|rub)?/gi;
  let m: RegExpExecArray | null;
  while ((m = scaledRegex.exec(cleaned)) !== null) {
    const base = parseUzNumber(m[1]);
    if (base === null || base <= 0) continue;
    const unit = m[2].toLowerCase();
    const extraMing = m[3] ? parseUzNumber(m[3]) || 0 : 0;
    const currRaw = (m[4] || '').toLowerCase();

    // "ming" faqat yonida valyuta yoki kontekst bo'lsa olinadi
    if (unit === 'ming' && !currRaw) continue;

    let mult = 1;
    if (unit.startsWith('mlrd') || unit.startsWith('milliard')) mult = 1_000_000_000;
    else if (unit.startsWith('mln') || unit.startsWith('million')) mult = 1_000_000;
    else if (unit === 'ming') mult = 1_000;

    const total = Math.round((base * mult + extraMing * 1_000) * 100) / 100;
    if (total < 1000 || total > 100_000_000_000) continue;

    let currency: 'UZS' | 'USD' | 'EUR' | 'RUB' = 'UZS';
    if (currRaw.includes('dollar') || currRaw.includes('usd') || currRaw === '$') currency = 'USD';
    else if (currRaw.includes('evro') || currRaw.includes('eur')) currency = 'EUR';
    else if (currRaw.includes('rub')) currency = 'RUB';

    candidates.push({ amount: total, currency, score: currRaw ? 3 : 2 });
  }

  // B) To'g'ridan-to'g'ri raqam + valyuta: "3.641.000 so'm", "1 230 000 sum", "2 500 AQSh dollari"
  const directRegex =
    /(?<!\d)(\d{1,3}(?:[\s.,]\d{3})+|\d{4,12})(?:[.,](\d{1,2}))?\s*(so'm|sum|aqsh\s*dollari|dollar|usd|\$|yevro|evro|eur|rubl|rub)\b/gi;
  while ((m = directRegex.exec(cleaned)) !== null) {
    const base = parseUzNumber(m[1]);
    if (base === null || base <= 0) continue;
    const frac = m[2] ? Number(`0.${m[2]}`) : 0;
    const total = Math.round((base + frac) * 100) / 100;
    const currRaw = m[3].toLowerCase();

    let currency: 'UZS' | 'USD' | 'EUR' | 'RUB' = 'UZS';
    if (currRaw.includes('dollar') || currRaw.includes('usd') || currRaw === '$') currency = 'USD';
    else if (currRaw.includes('evro') || currRaw.includes('eur')) currency = 'EUR';
    else if (currRaw.includes('rub')) currency = 'RUB';

    if (currency === 'UZS' && (total < 1_000 || total > 100_000_000_000)) continue;
    if (currency !== 'UZS' && (total < 1 || total > 50_000_000)) continue;

    candidates.push({ amount: total, currency, score: 4 });
  }

  // C) USD kichik summalar: "350 AQSh dollari", "500$"
  const smallFxRegex =
    /(?<!\d)(\d{1,4}(?:[.,]\d{1,2})?)\s*(aqsh\s*dollari|dollar|usd|\$|yevro|evro|eur)\b/gi;
  while ((m = smallFxRegex.exec(cleaned)) !== null) {
    const val = parseUzNumber(m[1]);
    if (val === null || val < 10 || val > 50_000_000) continue;
    const currRaw = m[2].toLowerCase();
    const currency: 'USD' | 'EUR' =
      currRaw.includes('evro') || currRaw.includes('eur') ? 'EUR' : 'USD';
    candidates.push({ amount: val, currency, score: 3 });
  }

  if (candidates.length === 0) {
    return { damageAmount: null, damageCurrency: 'UZS' };
  }

  // Eng ishonchli va asosiy (ko'pincha umumiy zarar eng katta summa bo'ladi) nomzodni tanlaymiz
  candidates.sort((a, b) => {
    if (a.currency === 'UZS' && b.currency !== 'UZS') return -1;
    if (b.currency === 'UZS' && a.currency !== 'UZS') return 1;
    if (b.score !== a.score) return b.score - a.score;
    return b.amount - a.amount;
  });

  return {
    damageAmount: candidates[0].amount,
    damageCurrency: candidates[0].currency,
  };
}

/**
 * Fabuladan asosiy kiber-platformani aniqlaydi.
 */
export function detectPlatformFromText(
  text: string | null | undefined,
): CriminalCasePlatform | null {
  if (!text) return null;
  const latin = normalizeApostrophes(cyrillicToLatinNormalized(text)).toLowerCase();

  if (/\b(telegram|telegramm|tg|bot)\b|@[a-z0-9_]{4,}/i.test(latin)) return 'TELEGRAM';
  if (/\b(instagram|insta)\b/i.test(latin)) return 'INSTAGRAM';
  if (/\b(olx|avtoelon|uybor|uzum\s*market)\b/i.test(latin)) return 'OLX';
  if (
    /\b(pubg|pug|free\s*fire|mobile\s*legends|brawl\s*stars|standoff|steam|o'yin\s*akkaunt)/i.test(
      latin,
    )
  ) {
    return 'GAME';
  }
  if (
    /\b(click|klik|payme|paynet|uzum|anor\s*bank|anorbank|tbc|alif|apelsin|oson|humo|uzcard|mobil\s*ilova|bank\s*ilova)/i.test(
      latin,
    )
  ) {
    return 'BANK_APP';
  }
  if (/\b(sms|qo'ng'iroq|telefon\s*orqali|qo'ng'iroq\s*qilib)\b/i.test(latin)) return 'SMS_CALL';
  if (/\b(sayt|veb|web|havola|ssilka|link|internet\s*sayt|https?:\/\/)/i.test(latin)) {
    return 'WEBSITE';
  }
  return null;
}

/**
 * Fabulani mavjud `crime_methods` jadvalidagi kanonik kodlarga (`1`..`28`) moslaydi.
 */
export function detectCrimeMethodCodeFromText(
  text: string | null | undefined,
  crimeArticleRaw?: string | null,
): string | null {
  if (!text) return null;
  const latin = normalizeApostrophes(cyrillicToLatinNormalized(text)).toLowerCase();
  const article = normalizeApostrophes(
    cyrillicToLatinNormalized(crimeArticleRaw || ''),
  ).toLowerCase();

  // 139/140 haqorat/tuhmat
  if (/139|140/.test(article) || /\b(haqorat|tuhmat|sharmanda|obro'sizlantir)/i.test(latin)) {
    return '21';
  }
  // APK / zararli dastur / fishing havola
  if (
    /\b(apk|troyan|virus|zararli\s*dastur|soxta\s*havola|fishing|havola\s*orqali|ssilka\s*orqali|ilova\s*(yukla|o'rnat)|dastur\s*(yukla|o'rnat)|simbad|foto\.apk|video\.apk)/i.test(
      latin,
    )
  ) {
    return '1';
  }
  // Telegram akkauntni egallab tanishlaridan qarz so'rash
  if (
    /(akkauntini\s*(egallab|qo'lga|buzib)|tanishlaridan|qarindoshlaridan|do'stlaridan).*(qarz|pul\s*so'ra)/i.test(
      latin,
    )
  ) {
    return '24';
  }
  // HMQO xodimlari nomidan
  if (
    /(iib|iiv|dxx|prokuratura|sud|mib|soliq)\s*(xodimi|boshlig'i|tergovchi).*nomidan/i.test(latin)
  ) {
    return '11';
  }
  // Rahbar nomidan feyk akkaunt
  if (/(rahbar|boshliq|direktor|hokim|mudir).*nomidan/i.test(latin)) {
    return '16';
  }
  // Onlayn kredit / mikroqarz rasmiylashtirish
  if (/(onlayn\s*kredit|mikroqarz|mikrozaym|kredit\s*rasmiylashtir)/i.test(latin)) {
    return '6';
  }
  // Kompensatsiya / moddiy yordam / kam foizli kredit va'da qilib
  if (/(kompensatsiya|moddiy\s*yordam|nafaqa|subsidiya|kam\s*foizli\s*kredit)/i.test(latin)) {
    return '25';
  }
  // PUBG / o'yin akkauntlari
  if (/(pubg|pug|free\s*fire|mobile\s*legends|brawl\s*stars|o'yin\s*akkaunt)/i.test(latin)) {
    return '12';
  }
  // Soxta qo'ng'iroq / SMS kod orqali karta boshqaruvini qo'lga kiritish
  if (
    /(sms\s*kod|maxfiy\s*kod|tasdiqlash\s*kod|bank\s*xodimi|click\s*xodimi|markaziy\s*bank).*?(qo'ng'iroq|kod|karta|o'zlashtir|yechib)/i.test(
      latin,
    )
  ) {
    return '2';
  }
  // Treyding / kripto / pul ko'paytirish
  if (
    /(treyding|trading|kripto|binance|bybit|birja|pul\s*ko'paytir|stavka|1xbet|mostbet)/i.test(
      latin,
    )
  ) {
    return '4';
  }
  // Investitsiya
  if (/(investitsiya|sarmoya|foyda\s*olish|daromad\s*olish)/i.test(latin)) {
    return '5';
  }
  // Aksiya / yutuqli o'yin
  if (/(aksiya|yutuq|yutib\s*oldi|sovrin|konkurs|lotereya)/i.test(latin)) {
    return '19';
  }
  // Chet elga ishga / o'qishga yuborish
  if (/(chet\s*(el|davlat)|koreya|yevropa|viza|ishga\s*yubor|o'qishga\s*kirit)/i.test(latin)) {
    return '18';
  }
  // Haydovchilik guvohnomasi (prava)
  if (/(haydovchilik\s*guvohnoma|prava\s*olib)/i.test(latin)) {
    return '23';
  }
  // Ijara e'lonlari
  if (/(ijara|kvartira\s*ijara|xonadon\s*ijara|uy\s*ijara)/i.test(latin)) {
    return '13';
  }
  // Telefon savdosi
  if (/(iphone|samsung|redmi|xiaomi|telefon\s*(sotib|sotish|buyurtma))/i.test(latin)) {
    return '15';
  }
  // Ijtimoiy tarmoq akkaunti/kanali sotib olish
  if (/(akkaunt|kanal|sahifa).*(sotib\s*ol|sotish|sotmoqchi)/i.test(latin)) {
    return '17';
  }
  // Kartasini yo'qotib qo'yish
  if (/(karta(?:si)?ni\s*yo'qot|yo'qotib\s*qo'y)/i.test(latin)) {
    return /bankomat/i.test(latin) ? '20' : '14';
  }
  // Onlayn savdo / oldindan to'lov
  if (
    /(olx|sotib\s*olish|sotish|buyurtma|oldindan\s*to'lov|yetkazib\s*berish|tovar|mahsulot|bo'lib\s*to'lash|nasiya|alif\s*nasiya|uzum\s*nasiya)/i.test(
      latin,
    )
  ) {
    return '3';
  }
  // Meros / xayriya
  if (/(meros|xayriya|ehson)/i.test(latin)) {
    return '9';
  }
  // Telegram orqali umumiy
  if (/\b(telegram|telegramm)\b/i.test(latin)) {
    return '10';
  }
  // Noma'lum yo'llar bilan yechib olingan
  if (/(noma'lum\s*(yo'l|sharoit|usul)|yechib\s*olingan)/i.test(latin)) {
    return '27';
  }

  return null;
}

/**
 * Fabuladan 102/112 murojaat kanali va murojaat raqamini (masalan "E№-37390") ajratadi.
 */
export function extractAppealInfoFromText(text: string | null | undefined): {
  appealChannel: '102' | '112' | null;
  appealNumberRaw: string | null;
} {
  if (!text) return { appealChannel: null, appealNumberRaw: null };

  let appealChannel: '102' | '112' | null = null;
  if (
    /(?:["“«']?112["”»']?\s*(?:рақам|тармоғ|хизмат|ишонч|оператор)|ииб(?:нинг)?\s*112)/i.test(text)
  ) {
    appealChannel = '112';
  } else if (
    /(?:["“«']?102["”»']?\s*(?:рақам|тармоғ|хизмат|ишонч|оператор)|иив\s*102|ииб(?:нинг)?\s*102)/i.test(
      text,
    )
  ) {
    appealChannel = '102';
  }

  let appealNumberRaw: string | null = null;
  const numMatch = /(?<![\p{L}\p{N}])([ЕE]\s*№\s*[-–]?\s*\d{3,8}|№\s*[-–]?\s*\d{4,8})/iu.exec(text);
  if (numMatch) {
    appealNumberRaw = numMatch[1].replace(/[()\s]+/g, '').replace(/^Е/i, 'E');
  }

  return { appealChannel, appealNumberRaw };
}

/**
 * Fabuladan jabrlanuvchi F.I.O va tug'ilgan sanasini ajratadi.
 */
export function extractVictimFromText(text: string | null | undefined): {
  victimFullName: string | null;
  victimBirthDate: string | null;
} {
  if (!text) return { victimFullName: null, victimBirthDate: null };

  // 1) Tug'ilgan sana (masalan: "14.09.1990 йилда туғилган" yoki "03.11.1985 й.т")
  let victimBirthDate: string | null = null;
  const dobMatch =
    /\b(\d{2})\.(\d{2})\.(19\d{2}|20[012]\d)\s*(?:йил(?:да)?\s*туғилган|й\.?\s*т\.?|yil(?:da)?\s*tug['’ʻ]?ilgan|y\.?\s*t\.?)/i.exec(
      text,
    );
  if (dobMatch) {
    const day = Number(dobMatch[1]);
    const month = Number(dobMatch[2]);
    const year = Number(dobMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 1920 && year <= 2020) {
      victimBirthDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // 2) Jabrlanuvchi F.I.O ("фуқаро Шаропов Иномжон Зикрилло ўғли" yoki "яшовчи Сафарова Шахло Фахриддин қизи")
  let victimFullName: string | null = null;
  const word = "[А-ЯЁЎҚҒҲA-Z][а-яёўқғҳa-z'’ʻ`-]{1,30}";
  const fioRegex = new RegExp(
    `(?:фуқаро|fuqaro|яшовчи|yashovchi)(?:\\s+\\d{2}\\.\\d{2}\\.\\d{4}\\s*(?:й\\.т\\.?|йилда\\s+туғилган|y\\.t\\.?))?\\s+(${word}\\s+${word}(?:\\s+${word}(?:\\s+(?:ўғли|қизи|o['’ʻ]?g['’ʻ]?li|qizi))?)?)`,
    'u',
  );
  const fioMatch = fioRegex.exec(text.slice(0, 450));
  if (fioMatch) {
    const rawCandidate = fioMatch[1].replace(/\s+/g, ' ').trim();
    const checkLatin = normalizeApostrophes(cyrillicToLatinNormalized(rawCandidate));
    // "Viloyat IIB" yoki "Qarshi Shahar" kabi joy nomlarini F.I.O sifatida olmaslik
    if (
      checkLatin.length >= 6 &&
      !/\b(viloyat|tuman|shahar|iib|iiv|mfy|ko'cha|qishloq|respublika|bank|karta|murojaat)\b/i.test(
        checkLatin,
      )
    ) {
      victimFullName = rawCandidate;
    }
  }

  return { victimFullName, victimBirthDate };
}

/**
 * 1-Shakl `solved_raw`, `investigation_result` va `card_approval_status` asosida
 * aniq protsessual bosqichni va haqiqiy `is_solved` qiymatini aniqlaydi.
 */
export function deriveProceduralStageAndSolved(params: {
  solvedRaw?: string | null;
  investigationResult?: string | null;
  cardApprovalStatus?: string | null;
}): {
  proceduralStage: CriminalCaseProceduralStage;
  isSolved: boolean;
} {
  const resLatin = normalizeApostrophes(
    cyrillicToLatinNormalized(params.investigationResult || ''),
  ).toLowerCase();
  const statusLatin = normalizeApostrophes(
    cyrillicToLatinNormalized(params.cardApprovalStatus || ''),
  ).toLowerCase();
  const explicitSolved = parseSolvedBoolean(params.solvedRaw);

  // 1) Sudga yuborilgan (JPK 388, JPK 381-12, ayblov xulosasi/dalolatnomasi)
  if (
    /388|381|ayblov\s*(xulosasi|dalolatnomasi)|sudga\s*yuboril/i.test(resLatin) ||
    /sudga\s*yuboril/i.test(statusLatin)
  ) {
    return { proceduralStage: 'SENT_TO_COURT', isSolved: true };
  }

  // 2) Tugatilgan / yarashuv (JPK 84 5-qism, JPK 584)
  if (
    /84\s*-?\s*modda|584\s*-?\s*modda|yarashuv|pushaymon|zararni\s*qoplagan/i.test(resLatin) ||
    /tugatilgan/i.test(statusLatin)
  ) {
    return { proceduralStage: 'TERMINATED', isSolved: true };
  }

  // 3) Qidiruv (JPK 364 1-qism 2-band — shaxs aniqlangan, qidiruvda!)
  if (/364.*2\s*-?\s*band|qidiruv/i.test(resLatin)) {
    return { proceduralStage: 'WANTED', isSolved: true };
  }

  // 4) To'xtatilgan — ayblanuvchi noma'lum (JPK 364 1-qism 1-band)
  if (/364.*1\s*-?\s*band|noma.?lum/i.test(resLatin) || /to'xtatilgan/i.test(statusLatin)) {
    return { proceduralStage: 'SUSPENDED_UNKNOWN', isSolved: explicitSolved };
  }

  // 5) Faol tergovda
  return { proceduralStage: 'IN_INVESTIGATION', isSolved: explicitSolved };
}

/**
 * Barcha fabula tahlillarini bitta qadamda yig'ib qaytaradi.
 */
export function analyzeCriminalCaseFabula(
  fabula: string | null | undefined,
  crimeArticleRaw?: string | null,
): FabulaInsights {
  const cards = extractCardMentionsWithRole(fabula);
  const phoneNumbers = extractPhoneNumbersFromText(fabula);
  const { damageAmount, damageCurrency } = extractDamageFromText(fabula);
  const platform = detectPlatformFromText(fabula);
  const crimeMethodCode = detectCrimeMethodCodeFromText(fabula, crimeArticleRaw);
  const { appealChannel, appealNumberRaw } = extractAppealInfoFromText(fabula);
  const { victimFullName, victimBirthDate } = extractVictimFromText(fabula);

  return {
    cards,
    cardNumbers: cards.map((c) => c.cardNumber),
    phoneNumbers,
    damageAmount,
    damageCurrency,
    platform,
    crimeMethodCode,
    appealChannel,
    appealNumberRaw,
    victimFullName,
    victimBirthDate,
  };
}

/**
 * Ikki alifboli (Kirill <-> Lotin) qidiruv va aqlli tavsiya uchun yagona lotincha matn yig'adi.
 * Asl `fabula` maydoniga tegmaydi!
 */
export function buildCriminalCaseSearchLatin(parts: {
  case_number?: string | null;
  external_stat_id?: string | null;
  previous_case_numbers?: PreviousCaseNumberEntry[] | null;
  fabula?: string | null;
  investigator_raw?: string | null;
  investigator_name?: string | null;
  organ_name?: string | null;
  district_name?: string | null;
  neighborhood_name?: string | null;
  crime_article?: string | null;
  officer_notes?: string | null;
  victim_full_name?: string | null;
  appeal_number_raw?: string | null;
}): string {
  const tokens: string[] = [];
  const push = (v?: string | null) => {
    const trimmed = v?.trim();
    if (trimmed) tokens.push(trimmed);
  };

  push(parts.external_stat_id);
  push(parts.case_number);
  if (Array.isArray(parts.previous_case_numbers)) {
    for (const prev of parts.previous_case_numbers) {
      push(prev?.number);
    }
  }
  push(parts.crime_article);
  push(parts.district_name);
  push(parts.neighborhood_name);
  push(parts.organ_name);
  push(parts.investigator_name);
  push(parts.investigator_raw);
  push(parts.victim_full_name);
  push(parts.appeal_number_raw);
  push(parts.fabula);
  push(parts.officer_notes);

  return normalizeApostrophes(cyrillicToLatinNormalized(tokens.join(' ')))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 1-Shakl Excel sanalarini xavfsiz Date ga aylantiradi.
 */
export function parseExcelDateFlexible(raw: unknown): Date | null {
  if (raw === null || raw === undefined || raw === '') return null;

  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw;
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
    const utcMs = Math.round((raw - 25569) * 86400 * 1000);
    const d = new Date(utcMs);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;

  const dmY = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (dmY) {
    const day = Number(dmY[1]);
    const month = Number(dmY[2]);
    const year = Number(dmY[3]);
    const hour = dmY[4] ? Number(dmY[4]) : 0;
    const min = dmY[5] ? Number(dmY[5]) : 0;
    const sec = dmY[6] ? Number(dmY[6]) : 0;
    if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}+05:00`;
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? null : d;
    }
  }

  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getUTCFullYear();
    if (y >= 1900 && y <= 2100) return parsed;
  }
  return null;
}

/**
 * "Ҳа" / "Ha" / "Да" / "true" / "1" -> true; "Йўқ" / "Yo'q" / "Нет" -> false
 */
export function parseSolvedBoolean(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const latin = normalizeApostrophes(cyrillicToLatinNormalized(raw)).trim().toLowerCase();
  if (!latin) return false;
  if (
    latin === 'ha' ||
    latin === 'xa' ||
    latin === 'da' ||
    latin === 'yes' ||
    latin === 'true' ||
    latin === '1'
  ) {
    return true;
  }
  if (latin.startsWith('ha ') || latin.startsWith('fosh etil')) {
    return true;
  }
  return false;
}

/**
 * Tuman nomlarini qiyoslash uchun normalizatsiya:
 * - "Chiroqchi t." va "Chiroqchi tumani" -> { stem: "chiroqchi", isCity: false }
 * - "Qarshi sh." va "Qarshi shahri" -> { stem: "qarshi", isCity: true }
 */
export function normalizeDistrictKey(raw: string): { full: string; stem: string; isCity: boolean } {
  const latin = normalizeApostrophes(cyrillicToLatinNormalized(raw || ''))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  const isCity = /(?:^|\s)(shahar|shahri|sh\.?)(?=\s|$)/i.test(latin);
  const stem = latin
    .replace(/(?:^|\s)(tumani|tuman|shahri|shahar|tum\.?|sh\.?|t\.?)(?=\s|$)/gi, ' ')
    .replace(/['`.,-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { full: latin, stem, isCity };
}

/**
 * JK moddasi satrini yagona formatga keltiradi: "168-модда" -> "168-modda"
 */
export function normalizeCrimeArticleLabel(raw: string): string {
  const latin = normalizeApostrophes(cyrillicToLatinNormalized(raw || ''))
    .replace(/\s+/g, ' ')
    .trim();
  const numMatch = /^(\d{1,3})\s*(?:[-–—]?\s*modda(?:si)?)?$/i.exec(latin);
  if (numMatch) {
    return `${numMatch[1]}-modda`;
  }
  return latin;
}

/**
 * Sarlavhani header mapping uchun normalizatsiya qiladi (bo'shliqlar, kirill/lotin, apostroflar)
 */
export function normalizeHeaderKey(raw: string): string {
  return normalizeApostrophes(cyrillicToLatinNormalized(raw || ''))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
