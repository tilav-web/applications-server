import { parseCrimeBandFilter, parseCrimePartFilter } from './criminal-cases.service';

describe('JK moddasi qism/band filtri', () => {
  it('qismdan faqat raqamni oladi', () => {
    expect(parseCrimePartFilter('3')).toEqual(['3']);
    expect(parseCrimePartFilter('2-қисми, 03,3')).toEqual(['2', '3']);
    expect(parseCrimePartFilter("'; drop table x; --")).toEqual([]);
    expect(parseCrimePartFilter(undefined)).toEqual([]);
  });

  it('bandni bitta kirill harfga keltiradi', () => {
    expect(parseCrimeBandFilter('б,в')).toEqual(['б', 'в']);
    expect(parseCrimeBandFilter('b, "g", Б')).toEqual(['б', 'г']);
    expect(parseCrimeBandFilter('ab,1,')).toEqual([]);
  });
});
