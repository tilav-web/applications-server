import type { EntityManager } from 'typeorm';

import { findVictimCitizenId } from './criminal-cases-victim.util';

function managerWith(candidates: Array<Record<string, unknown>>) {
  const qb = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(candidates),
  };
  const createQueryBuilder = jest.fn().mockReturnValue(qb);
  const manager = { createQueryBuilder };
  return { manager: manager as unknown as EntityManager, qb, createQueryBuilder };
}

describe('findVictimCitizenId', () => {
  const name = 'Karimov Aziz Bahodirovich';

  it("ism + tug'ilgan sana teng va yagona nomzod bo'lsa id qaytaradi (alifbo/tartibdan mustaqil)", async () => {
    const { manager, qb } = managerWith([
      { id: 'c1', full_name: 'Азиз Каримов Баходирович', birth_date: '1990-05-01' },
    ]);
    await expect(findVictimCitizenId(manager, name, '1990-05-01')).resolves.toBe('c1');
    expect(qb.andWhere).toHaveBeenCalledWith('c.birth_date = :vBirth', { vBirth: '1990-05-01' });
  });

  it("tug'ilgan sana yo'q bo'lsa DB ga murojaat qilmasdan null (faqat ism bo'yicha moslanmaydi)", async () => {
    const { manager, createQueryBuilder } = managerWith([]);
    await expect(findVictimCitizenId(manager, name, null)).resolves.toBeNull();
    expect(createQueryBuilder).not.toHaveBeenCalled();
  });

  it("3 tadan kam so'zli ism bog'lanmaydi", async () => {
    const { manager, createQueryBuilder } = managerWith([]);
    await expect(findVictimCitizenId(manager, 'Karimov Aziz', '1990-05-01')).resolves.toBeNull();
    expect(createQueryBuilder).not.toHaveBeenCalled();
  });

  it("2+ mos fuqaro (noaniq) bo'lsa null", async () => {
    const { manager } = managerWith([
      { id: 'c1', full_name: name, birth_date: '1990-05-01' },
      { id: 'c2', full_name: name, birth_date: '1990-05-01' },
    ]);
    await expect(findVictimCitizenId(manager, name, '1990-05-01')).resolves.toBeNull();
  });

  it("nomzod ismi boshqa so'zlardan iborat bo'lsa (ILIKE qisman moslik) null", async () => {
    const { manager } = managerWith([
      { id: 'c1', full_name: 'Karimov Aziz Bahodirovich Ismoilov', birth_date: '1990-05-01' },
    ]);
    await expect(findVictimCitizenId(manager, name, '1990-05-01')).resolves.toBeNull();
  });

  it("11 ta nomzod (limitdan ko'p) noaniq hisoblanadi", async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({
      id: 'c' + i,
      full_name: i === 0 ? name : name + ' Boshqa',
      birth_date: '1990-05-01',
    }));
    const { manager, qb } = managerWith(many);
    await expect(findVictimCitizenId(manager, name, '1990-05-01')).resolves.toBeNull();
    expect(qb.take).toHaveBeenCalledWith(11);
  });

  it('Date kiritilsa Toshkent sanasi ishlatiladi', async () => {
    const { manager, qb } = managerWith([]);
    await findVictimCitizenId(manager, name, new Date('1990-04-30T20:00:00Z'));
    expect(qb.andWhere).toHaveBeenCalledWith('c.birth_date = :vBirth', { vBirth: '1990-05-01' });
  });

  it("nomzod topilmasa null; manager bo'lmasa null", async () => {
    const { manager } = managerWith([]);
    await expect(findVictimCitizenId(manager, name, '1990-05-01')).resolves.toBeNull();
    await expect(findVictimCitizenId(undefined, name, '1990-05-01')).resolves.toBeNull();
  });
});
