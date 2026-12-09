export interface KnowledgeBaseChunk {
  id: string;
  category: 'criminal_code' | 'sla' | 'procedure' | 'bank_request';
  title: string;
  keywords: string[];
  content: string;
  source: string;
}

/**
 * Curated non-PII Uzbek legal, SLA, and operational knowledge chunks synced to
 * employee Desktop Agents inside `/api/agent/knowledge-pack` (< 50 KB total).
 */
export const UZ_LEGAL_KB_ITEMS: readonly KnowledgeBaseChunk[] = [
  {
    id: 'jk-168-1',
    category: 'criminal_code',
    title: 'O‘zR JK 168-modda — Firibgarlik (umumiy tarkib)',
    keywords: ['168', '168-modda', 'firibgarlik', 'aldash', 'ishonchni suiistemol'],
    content:
      'JK 168-modda: Aldash yoki ishonchni suiiste’mol qilish yo‘li bilan o‘zganing mulkini yoki o‘zganing mulkiga bo‘lgan huquqni qo‘lga kiritish firibgarlik hisoblanadi. Axborot tizimlaridan (Telegram, SMS-kod, soxta sayt, APK) foydalanib sodir etilgan firibgarlik og‘irlashtiruvchi holat sifatida malakalanadi.',
    source: 'O‘zR Jinoyat kodeksi, 168-modda',
  },
  {
    id: 'jk-168-3',
    category: 'criminal_code',
    title: 'O‘zR JK 168-modda 3-qism — Axborot texnologiyalaridan foydalanib firibgarlik',
    keywords: [
      '168-modda 3-qism',
      '168 3',
      'axborot tizimi',
      'kiberfiribgarlik',
      'takroran',
      'ko‘p miqdor',
    ],
    content:
      'JK 168-modda 3-qismi: Firibgarlik ko‘p miqdorda, takroran yoki xavfli retsidivist tomonidan, xizmat mavqeidan foydalanib yoxud axborot tizimidan, shu jumladan axborot texnologiyalaridan foydalanib sodir etilgan bo‘lsa qo‘llanadi. Ko‘p miqdor — BHMning 300 dan 500 baravarigacha bo‘lgan zarar.',
    source: 'O‘zR Jinoyat kodeksi, 168-modda 3-qism',
  },
  {
    id: 'jk-168-4',
    category: 'criminal_code',
    title: 'O‘zR JK 168-modda 4-qism — Juda ko‘p miqdorda yoki uyushgan guruh firibgarligi',
    keywords: ['168-modda 4-qism', '168 4', 'juda ko‘p miqdor', 'uyushgan guruh', 'klaster'],
    content:
      'JK 168-modda 4-qismi: Firibgarlik juda ko‘p miqdorda (BHMning 500 baravari va undan ortiq), o‘ta xavfli retsidivist tomonidan yoki uyushgan guruh tomonidan yoxud uning manfaatlarini ko‘zlab sodir etilganda qo‘llanadi.',
    source: 'O‘zR Jinoyat kodeksi, 168-modda 4-qism',
  },
  {
    id: 'jk-169-3',
    category: 'criminal_code',
    title: 'O‘zR JK 169-modda 3-qism — Kompyuter tizimiga ruxsatsiz kirib o‘g‘rilik',
    keywords: ['169', '169-modda', 'o‘g‘rilik', 'karta', 'ruxsatsiz yechish', 'sms', 'apk'],
    content:
      'JK 169-modda 3-qismi "b" bandi: Jabrlanuvchining plastik kartasi yoki bank hisobvarag‘idan uning roziligisiz, kompyuter tizimiga ruxsatsiz kirib (zararli APK, masofaviy boshqaruv, ruxsatsiz o‘tkazma) yashirin ravishda pul mablag‘larini talon-toroj qilish kiber-o‘g‘rilik sifatida malakalanadi.',
    source: 'O‘zR Jinoyat kodeksi, 169-modda 3-qism',
  },
  {
    id: 'jk-278-2',
    category: 'criminal_code',
    title: 'O‘zR JK 278²-modda — Kompyuter axborotidan qonunga xilof ravishda foydalanish',
    keywords: [
      '278',
      '278-2',
      'kompyuter axboroti',
      'ruxsatsiz kirish',
      'xakerlik',
      'akkaunt buzish',
    ],
    content:
      'JK 278²-modda: Himoyalangan kompyuter axborotidan qonunga xilof ravishda (ruxsatsiz) foydalanish, akkaunt yoki tizimni buzib kirish hamda ma’lumotlarni o‘zgartirish, nusxalash yoki yo‘q qilish uchun jinoiy javobgarlik belgilangan.',
    source: 'O‘zR Jinoyat kodeksi, 278²-modda',
  },
  {
    id: 'jk-278-6',
    category: 'criminal_code',
    title: 'O‘zR JK 278⁶-modda — Zararli dasturlar (APK/Trojan) yaratish va tarqatish',
    keywords: ['278-6', 'zararli dastur', 'apk', 'virus', 'trojan', 'fayl tarqatish'],
    content:
      'JK 278⁶-modda: Kompyuter tizimiga ruxsatsiz kirish, SMS va bank ilovalarini egallash uchun mo‘ljallangan zararli dasturlar (xususan soxta .apk fayllar) yaratish, ishlatish yoki tarqatish alohida jinoyat tarkibini tashkil etadi.',
    source: 'O‘zR Jinoyat kodeksi, 278⁶-modda',
  },
  {
    id: 'sla-app-deadline',
    category: 'sla',
    title: 'Arizalarni ko‘rib chiqish (SLA) muddatlari va uzaytirish tartibi',
    keywords: [
      'sla',
      'muddat',
      'necha kun',
      'ko‘rib chiqish muddati',
      'uzaytirish',
      '10 kun',
      '30 kun',
    ],
    content:
      'Jinoyat haqidagi ariza va xabarlar JPK 329-moddasiga muvofiq darhol, tekshirish talab etilganda 10 sutkagacha ko‘rib chiqiladi. Alohida murakkab holatlarda (bank/provayder javoblarini kutish) prokuror ruxsati bilan 1 oygacha (30 sutka) uzaytirilishi mumkin. Tizimda muddat tugashiga 24–72 soat qolganda SLA ogohlantirish chiqadi.',
    source: 'O‘zR JPK 329-modda va E-Cyber SLA reglamenti',
  },
  {
    id: 'proc-bank-request',
    category: 'bank_request',
    title: 'Bank va to‘lov provayderlariga (Payme/Click/Uzum) rasmiy so‘rov tartibi',
    keywords: [
      'bank so‘rov',
      'provayder',
      'payme',
      'click',
      'uzum',
      'karta egasi',
      'ip',
      'tranzaksiya',
    ],
    content:
      'Bank va to‘lov tizimlariga yuboriladigan rasmiy so‘rovda quyidagilar aniq ko‘rsatilishi shart: 1) 16 xonali yuboruvchi va qabul qiluvchi karta raqamlari, 2) o‘tkazma aniq sanasi, vaqti va summasi, 3) tranzaksiya ID (RRN), 4) qabul qiluvchi karta egasining KYC/pasport ma’lumotlari, bog‘langan telefon, IP manzil va keyingi tranzit kartalar zanjiri.',
    source: 'Kiberxavfsizlik tergovga qadar tekshiruv yo‘riqnomasi',
  },
  {
    id: 'proc-card-block',
    category: 'procedure',
    title: 'Dropper va tranzit kartalarni tezkor tekshirish hamda bloklash',
    keywords: ['dropper', 'tranzit karta', 'bloklash', 'tezkor chora', 'radar', 'koliziya'],
    content:
      'Yangi ariza kiritilganda avval Tezkor Radar orqali 16 xonali karta va telefon raqami tekshiriladi. Agar karta 2 va undan ortiq jabrlanuvchida qatnashgan bo‘lsa (dropper signali), moliyaviy oqim sxemasidan keyingi tranzit kartalar aniqlanib, emitent bankka hisobni vaqtincha cheklash bo‘yicha shoshilinch xat yuboriladi.',
    source: 'E-Cyber operativ reglament',
  },
  {
    id: 'proc-telegram-evidence',
    category: 'procedure',
    title: 'Telegram, Instagram va raqamli dalillarni rasmiylashtirish',
    keywords: ['telegram', 'dalil', 'skrinshot', 'id', 'username', 'imei', 'ip'],
    content:
      'Raqamli izlar (Telegram numeric ID, username, telefon, telefon IMEI, IP manzil, soxta sayt domeni, zararli .apk fayl SHA-256 xeshi) ko‘zdan kechirish bayonnomasi bilan rasmiylashtiriladi va E-Cyber tizimidagi "Raqamli izlar" bo‘limiga takrorlanmas identifikator sifatida kiritiladi.',
    source: 'Raqamli dalillarni qayd etish yo‘riqnomasi',
  },
];
