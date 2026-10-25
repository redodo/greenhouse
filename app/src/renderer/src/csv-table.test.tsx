import React from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import CsvTable, { isCsvPath, matchRanges, parseCsv } from './csv-table';

describe('parseCsv', () => {
  it('reads quoted fields with delimiters, line breaks and escaped quotes', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi""\nthere"\n', ',')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"\nthere'],
    ]);
  });

  it('keeps empty fields and splits a TSV on tabs', () => {
    expect(parseCsv('a\t\tc\n,', '\t')).toEqual([['a', '', 'c'], [',']]);
  });
});

describe('isCsvPath', () => {
  it('matches .csv and .tsv only', () => {
    expect(isCsvPath('data/People.CSV')).toBe(true);
    expect(isCsvPath('x.tsv')).toBe(true);
    expect(isCsvPath('x.csv.md')).toBe(false);
  });
});

describe('matchRanges', () => {
  it('finds every case-insensitive occurrence without overlap', () => {
    expect(matchRanges('Banana', 'an')).toEqual([
      [1, 3],
      [3, 5],
    ]);
    expect(matchRanges('aaa', 'aa')).toEqual([[0, 2]]);
    expect(matchRanges('London', '')).toEqual([]);
  });
});

describe('CsvTable', () => {
  const text = 'name,city\nAda Lovelace,London\nGrace Hopper,New York\nAlan Turing,London\n';

  it('filters rows by every non-empty column filter', () => {
    render(<CsvTable text={text} path="people.csv" />);
    expect(screen.getByText('3 rows')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Filter city'), { target: { value: 'lon' } });
    expect(screen.getByText('2 of 3 rows')).toBeTruthy();
    expect(screen.queryByText('Grace Hopper')).toBeNull();
    // The matched part of each cell is marked the way the title bar search marks one.
    const marks = [...document.querySelectorAll('mark.tbs-mark')].map((m) => m.textContent);
    expect(marks).toEqual(['Lon', 'Lon']);

    fireEvent.change(screen.getByLabelText('Filter name'), { target: { value: 'ada' } });
    expect(screen.getByText('1 of 3 rows')).toBeTruthy();
    expect(screen.queryByText('Alan Turing')).toBeNull();

    fireEvent.click(screen.getByText('Clear filters'));
    expect(screen.getByText('3 rows')).toBeTruthy();
  });

  it('says so when no row matches', () => {
    render(<CsvTable text={text} path="people.csv" />);
    fireEvent.change(screen.getByLabelText('Filter city'), { target: { value: 'Paris' } });
    expect(screen.getByText('No rows match these filters.')).toBeTruthy();
  });

  it('draws only a window of a large file while its filters search every row', () => {
    const big = 'n,word\n' + Array.from({ length: 5000 }, (_, i) => `${i + 1},w${i + 1}`).join('\n') + '\n';
    render(<CsvTable text={big} path="big.csv" />);
    expect(screen.getByText('5000 rows')).toBeTruthy();
    const drawn = document.querySelectorAll('tr.csv-row').length;
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(100);

    fireEvent.change(screen.getByLabelText('Filter word'), { target: { value: 'w4999' } });
    expect(screen.getByText('1 of 5000 rows')).toBeTruthy();
    expect(screen.getByText('4999')).toBeTruthy();
  });

  it('shows a line break inside a quoted field as one line', () => {
    render(<CsvTable text={'a,b\n"one\ntwo",x\n'} path="x.csv" />);
    expect(screen.getByText('one↵two')).toBeTruthy();
  });
});
