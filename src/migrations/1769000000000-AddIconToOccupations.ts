import { MigrationInterface, QueryRunner } from 'typeorm';

/** Kasb va kasb toifalari uchun hodim tanlaydigan ikonka (lucide nomi) + boshlang'ich ikonkalar. */
// Migratsiya o'zgarmas bo'lishi uchun ro'yxatlar shu yerda (keyinchalik data fayli o'zgarsa ham)
const CATEGORY_ICONS: Record<string, string> = {
  DAVLAT_XIZMATI: 'Landmark',
  HUQUQ_TARTIBOT: 'Shield',
  TALIM_FAN: 'GraduationCap',
  TIBBIYOT: 'Stethoscope',
  BANK_MOLIYA: 'Banknote',
  TADBIRKORLIK_SAVDO: 'Store',
  IT_MEDIA: 'Laptop',
  SANOAT_ENERGETIKA: 'Factory',
  QURILISH_KOMMUNAL: 'HardHat',
  TRANSPORT_LOGISTIKA: 'Truck',
  QISHLOQ_XOJALIGI: 'Tractor',
  XIZMAT_KORSATISH: 'ChefHat',
  NAFAQAXORLAR: 'HeartHandshake',
  VAQTINCHA_ISHSIZ: 'UserX',
  VAQTINCHA_ISHSIZLAR: 'UserX',
  CHET_EL_FUQAROLARI: 'Plane',
};

const OCCUPATION_ICONS: Record<string, string> = {
  'Hokimiyat xodimi': 'Landmark',
  'Vazirlik / davlat idorasi xodimi': 'Building2',
  'Mahalla xodimi (rais, hokim yordamchisi va b.)': 'Users',
  'Soliq / bojxona / kadastr xodimi': 'ReceiptText',
  'Davlat xizmatlari markazi xodimi': 'FileText',
  'Boshqa davlat xizmatchisi': 'Briefcase',
  'Huquq-tartibot organlari xodimi': 'ShieldCheck',
  'Harbiy xizmatchi (Mudofaa / Milliy gvardiya)': 'Medal',
  'Favqulodda vaziyatlar xodimi (FVV)': 'Siren',
  'Sud / prokuratura / adliya xodimi': 'Scale',
  'Advokat / huquqshunos (yurist)': 'Gavel',
  "Maktab o'qituvchisi": 'School',
  "Oliy ta'lim o'qituvchisi / professor": 'GraduationCap',
  "Bog'cha tarbiyachisi": 'Baby',
  "O'quv markazi o'qituvchisi / repetitor": 'BookOpen',
  "Ta'lim muassasasi rahbari / xodimi": 'Presentation',
  'Talaba (OTM)': 'BookOpenCheck',
  "Litsey / texnikum / kollej o'quvchisi": 'NotebookPen',
  "Maktab o'quvchisi": 'Backpack',
  'Shifokor (vrach)': 'Stethoscope',
  'Hamshira / feldsher': 'Syringe',
  Stomatolog: 'Smile',
  'Farmatsevt / dorixona xodimi': 'Pill',
  'Kichik tibbiy xodim / laborant': 'FlaskConical',
  'Bank xodimi': 'Banknote',
  "To'lov tashkiloti / fintex xodimi (Payme, Click, Uzum va b.)": 'Smartphone',
  'Buxgalter / auditor': 'Calculator',
  'Iqtisodchi / moliyachi': 'TrendingUp',
  "Sug'urta / mikromoliya xodimi": 'Umbrella',
  'Yakka tartibdagi tadbirkor (YaTT)': 'Store',
  "Korxona / MChJ rahbari (ta'sischisi)": 'Building',
  "Do'kon / bozor sotuvchisi": 'ShoppingBasket',
  'Onlayn savdo / marketpleys sotuvchisi': 'ShoppingCart',
  'Savdo agenti / menejer': 'Handshake',
  'Kassir / omborchi': 'Package',
  'Dasturchi / IT mutaxassisi': 'Code',
  'Dizayner / SMM / marketolog': 'Palette',
  'Aloqa va telekommunikatsiya xodimi': 'RadioTower',
  'Bloger / jurnalist / OAV xodimi': 'Megaphone',
  Frilanser: 'Laptop',
  'Neft-gaz sohasi xodimi': 'Fuel',
  'Energetika / elektr tarmoqlari xodimi': 'Zap',
  'Zavod / fabrika ishchisi': 'Factory',
  'Muhandis / texnolog': 'Cog',
  'Tikuvchilik / yengil sanoat ishchisi': 'Scissors',
  "Quruvchi / usta (suvoqchi, g'isht teruvchi, bo'yoqchi va b.)": 'HardHat',
  'Prorab / arxitektor / muhandis-quruvchi': 'Ruler',
  'Elektrik / santexnik / payvandchi': 'Wrench',
  'Kommunal xizmat xodimi (suv, gaz, obodonlashtirish)': 'Droplets',
  'Taksi haydovchisi': 'CarTaxiFront',
  'Yuk mashinasi / avtobus haydovchisi': 'Truck',
  'Kuryer / yetkazib beruvchi': 'Bike',
  "Temir yo'l / aviatsiya xodimi": 'TrainFront',
  'Avtoservis ustasi / mexanik': 'Car',
  "Fermer / dehqon xo'jaligi rahbari": 'Tractor',
  'Dehqon / dala ishchisi': 'Wheat',
  "Chorvador / bog'bon": 'Sprout',
  'Agronom / veterinar': 'Leaf',
  'Oshpaz / ofitsiant / umumiy ovqatlanish xodimi': 'ChefHat',
  "Sartarosh / go'zallik saloni ustasi": 'Sparkles',
  'Mehmonxona / turizm xodimi': 'Hotel',
  "Qo'riqchi / xavfsizlik xodimi": 'Shield',
  "Hunarmand / ta'mirlovchi usta": 'Hammer',
  "Boshqa xizmat ko'rsatish xodimi": 'ConciergeBell',
  "Yoshga doir nafaqaxo'r": 'HeartHandshake',
  "Nogironligi bo'lgan shaxs": 'Accessibility',
  "Boquvchisini yo'qotgan shaxs": 'Heart',
  'Vaqtincha ishsiz': 'UserX',
  'Uy bekasi': 'House',
  'Mavsumiy / kunlik ishchi': 'CalendarClock',
  'Xorijda ishlovchi (mehnat migranti)': 'PlaneTakeoff',
  'Sayyoh / chet el mehmoni': 'Plane',
  'Xorijiy kompaniya vakili / mutaxassisi': 'Globe',
  'Xorijiy talaba': 'GraduationCap',
};

export class AddIconToOccupations1769000000000 implements MigrationInterface {
  name = 'AddIconToOccupations1769000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "occupations" ADD COLUMN IF NOT EXISTS "icon" varchar(64) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "occupation_categories" ADD COLUMN IF NOT EXISTS "icon" varchar(64) NULL`,
    );
    // Faqat bo'sh joylarga — hodim tanlagan ikonkaga tegilmaydi
    for (const [code, icon] of Object.entries(CATEGORY_ICONS)) {
      await queryRunner.query(
        `UPDATE "occupation_categories" SET "icon" = $1 WHERE "code" = $2 AND "icon" IS NULL`,
        [icon, code],
      );
    }
    for (const [name, icon] of Object.entries(OCCUPATION_ICONS)) {
      await queryRunner.query(
        `UPDATE "occupations" SET "icon" = $1 WHERE LOWER(TRIM("name")) = LOWER($2) AND "icon" IS NULL`,
        [icon, name],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "occupations" DROP COLUMN IF EXISTS "icon"`);
    await queryRunner.query(`ALTER TABLE "occupation_categories" DROP COLUMN IF EXISTS "icon"`);
  }
}
