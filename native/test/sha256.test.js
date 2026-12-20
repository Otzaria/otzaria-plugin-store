// SHA-256 המצטבר שמגבב את הארכיון לפני שנכתב ליד `.otztrust`. הוא מושווה
// ל-`node:crypto`, כי טעות בו הייתה מוחקת את סימון האמון מכל התוספים.

import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {describe, it} from 'node:test';

import {Sha256, sha256OfFile} from '../web/js/util/sha256.js';

const reference = (bytes) => createHash('sha256').update(bytes).digest('hex');

describe('Sha256', () => {
  it('הווקטורים הידועים', () => {
    assert.equal(new Sha256().digestHex(),
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    assert.equal(new Sha256().update(Buffer.from('abc')).digestHex(),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('אורכים סביב גבולות הבלוק והריפוד', () => {
    for (const length of [1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128,
                          1000]) {
      const bytes = randomBytes(length);
      assert.equal(new Sha256().update(bytes).digestHex(), reference(bytes),
                   `אורך ${length}`);
    }
  });

  it('פיצול לקטעים בכל גודל נותן אותו תקציר', () => {
    const bytes = randomBytes(5000);
    for (const step of [1, 7, 63, 64, 65, 1000]) {
      const hash = new Sha256();
      for (let i = 0; i < bytes.length; i += step) {
        hash.update(bytes.subarray(i, i + step));
      }
      assert.equal(hash.digestHex(), reference(bytes), `קטעים של ${step}`);
    }
  });
});

describe('sha256OfFile', () => {
  const fsWith = (bytes) => ({
    reads: 0,
    async readBase64(path, offset, length) {
      this.reads++;
      return bytes.subarray(offset, offset + length).toString('base64');
    },
  });

  it('קורא קטעים עד סוף הקובץ', async () => {
    const bytes = randomBytes(10_000);
    const fs = fsWith(bytes);
    assert.equal(await sha256OfFile(fs, 'x', 4096), reference(bytes));
    assert.equal(fs.reads, 4, 'שלושה קטעים ועוד קריאה ריקה בסוף');
  });

  it('ברירת המחדל מגבילה עבודת CPU בכל קריאת גשר', async () => {
    const bytes = randomBytes(1024 * 1024);
    const fs = fsWith(bytes);
    const read = fs.readBase64;
    fs.readBase64 = function(path, offset, length) {
      assert.ok(length <= 256 * 1024, 'הגיבוב רץ ב-thread של הממשק');
      return read.call(this, path, offset, length);
    };
    assert.equal(await sha256OfFile(fs, 'x'), reference(bytes));
    assert.ok(fs.reads > 1);
  });

  it('קובץ ריק', async () => {
    assert.equal(await sha256OfFile(fsWith(Buffer.alloc(0)), 'x'),
                 reference(Buffer.alloc(0)));
  });

  it('כשל קריאה מתגלגל החוצה', async () => {
    await assert.rejects(sha256OfFile({
      readBase64: async () => {
        throw new Error('נעול');
      },
    }, 'x'));
  });
});
