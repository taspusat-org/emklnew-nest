import { describe, expect, it } from '@jest/globals';
import {
  CreateTarifbiayaemklSchema,
  normalizeNominal,
} from './create-tarifbiayaemkl.dto';
import { UpdateTarifbiayaemklSchema } from './update-tarifbiayaemkl.dto';

const valid = {
  biayaemkl_id: '02-BIAYA',
  pelayaran_id: '02-PEL',
  container_id: '02-CON',
  tujuankapal_id: '02-TUJ',
  tglberlaku: '01-02-2027',
  nominal: '1,250,000.00',
  keterangan: '',
  statusaktif: '02-AKTIF',
};

/**
 * Pesan error per field (path[0]) dari hasil safeParse. Lebih dari satu pesan
 * untuk field yang sama digabung ' | ', supaya error ganda ikut terdeteksi.
 */
function errorsOf(input: Record<string, unknown>) {
  const result = CreateTarifbiayaemklSchema.safeParse(input);
  if (result.success) return {};
  const errors: Record<string, string> = {};
  result.error.issues.forEach((i) => {
    const key = String(i.path[0]);
    errors[key] = errors[key] ? `${errors[key]} | ${i.message}` : i.message;
  });
  return errors;
}

describe('normalizeNominal', () => {
  it.each([
    ['1,250,000.00', '1250000.00'],
    ['1250000.5', '1250000.50'],
    ['0', '0.00'],
    ['007', '7.00'],
    [1500, '1500.00'],
    // Batas numeric(18,2) tetap utuh (tidak lewat Number/double).
    ['9,999,999,999,999,999.99', '9999999999999999.99'],
  ])('%p -> %p', (input, expected) => {
    expect(normalizeNominal(input)).toBe(expected);
  });

  it.each(['', 'abc', '-1', '1.234', '1e5', '10000000000000000', null])(
    '%p ditolak',
    (input) => {
      expect(normalizeNominal(input)).toBeNull();
    },
  );
});

describe('CreateTarifbiayaemklSchema', () => {
  it('menerima payload form yang lengkap (keterangan boleh kosong)', () => {
    expect(errorsOf(valid)).toEqual({});
    expect(errorsOf({ ...valid, keterangan: undefined })).toEqual({});
  });

  it('keempat id referensi, tgl berlaku, nominal, dan status aktif wajib', () => {
    expect(
      errorsOf({
        ...valid,
        biayaemkl_id: '',
        pelayaran_id: '  ',
        container_id: undefined,
        tujuankapal_id: null,
        tglberlaku: '',
        nominal: '',
        statusaktif: '',
      }),
    ).toEqual({
      biayaemkl_id: 'BIAYA EMKL WAJIB DIISI',
      pelayaran_id: 'PELAYARAN WAJIB DIISI',
      container_id: 'CONTAINER WAJIB DIISI',
      tujuankapal_id: 'TUJUAN KAPAL WAJIB DIISI',
      tglberlaku: 'TGL BERLAKU WAJIB DIISI',
      nominal: 'NOMINAL WAJIB DIISI',
      statusaktif: 'STATUS AKTIF WAJIB DIISI',
    });
  });

  it('tanggal harus DD-MM-YYYY yang valid', () => {
    expect(errorsOf({ ...valid, tglberlaku: '31-02-2027' })).toEqual({
      tglberlaku: 'TGL BERLAKU TIDAK VALID (DD-MM-YYYY)',
    });
  });

  it('nominal negatif atau melebihi numeric(18,2) ditolak', () => {
    expect(errorsOf({ ...valid, nominal: '-5,000.00' })).toEqual({
      nominal: 'NOMINAL TIDAK BOLEH NEGATIF',
    });
    expect(errorsOf({ ...valid, nominal: '12,345,678,901,234,567' })).toEqual({
      nominal: 'NOMINAL HARUS ANGKA, MAKSIMAL 16 DIGIT DAN 2 DESIMAL',
    });
  });

  it('update memakai aturan yang sama', () => {
    expect(
      UpdateTarifbiayaemklSchema.safeParse({ ...valid, id: 'x' }).success,
    ).toBe(true);
    expect(
      UpdateTarifbiayaemklSchema.safeParse({ ...valid, pelayaran_id: '' })
        .success,
    ).toBe(false);
  });
});
