// "הרחבות לאוצריא" ו"תוספים עצמאיים", וקובץ ה-`.otztrust` שליד כל ארכיון.
//
// המחשב המנותק אינו מדבר עם האתר לעולם, ולכן מה שאוצריא תדע שם על אימות
// התוסף הוא רק מה שהחנות הזו מניחה ליד הארכיון שהיא מוסרת לה. הבדיקות
// כאן שומרות על שני הדברים: שהקובץ נכתב, מתעדכן, נמחק ונוסע עם הארכיון,
// ושמראה מאתר ישן נראית ומתנהגת בדיוק כמו קודם.

import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {StoreController} from '../web/js/controller.js';
import {InstallStatus, PluginCatalog, PluginLocalFile, StorePlugin}
    from '../web/js/store/models.js';
import {PluginMirrorStore} from '../web/js/store/mirror_store.js';
import {PluginMirrorSync} from '../web/js/store/mirror_sync.js';
import {PluginsManager, installLocalUrl}
    from '../web/js/store/plugins_manager.js';
import {comparePeek} from '../web/js/store/online_peek.js';
import {
  StoreSection,
  TrustMark,
  hasTrustMarks,
  normalizeTrustToken,
  sectionOf,
  syncTrustSidecar,
  trustMarkOf,
} from '../web/js/store/plugin_trust.js';
import {S} from '../web/js/strings.js';

const TOKEN_A = 'eyJ2IjoxLCJ1aWQiOiJhIn0.c2lnbmF0dXJlLUE';
const TOKEN_B = 'eyJ2IjoxLCJ1aWQiOiJiIn0.c2lnbmF0dXJlLUI';

const PATHS = Object.freeze({
  dataDir: 'C:\\Data',
  pluginsDir: 'C:\\Data\\plugins',
  catalogPath: 'C:\\Data\\catalog.json',
});

const trim = (path) => path.replace(/[\\/]+$/, '');
const key = (path) => trim(path).toLowerCase();

/** fs בזיכרון בחוזה שהגשר חושף. כל כתיבה נספרת ב-`writes`. */
function memoryFs(seed = {}) {
  const files = new Map();
  for (const [path, text] of Object.entries(seed)) {
    files.set(key(path), {path: trim(path), text});
  }
  return {
    files,
    writes: [],
    has(path) {
      return files.has(key(path));
    },
    text(path) {
      return files.get(key(path))?.text;
    },
    async readText(path) {
      const entry = files.get(key(path));
      if (entry === undefined) throw new Error(`אין קובץ ${path}`);
      return entry.text;
    },
    async writeText(path, text) {
      this.writes.push(path);
      files.set(key(path), {path: trim(path), text});
      return true;
    },
    async kind(path) {
      const k = key(path);
      if (files.has(k)) return 'file';
      for (const existing of files.keys()) {
        if (existing.startsWith(`${k}\\`)) return 'dir';
      }
      return 'none';
    },
    async fileExists(path) {
      return (await this.kind(path)) === 'file';
    },
    async dirExists(path) {
      return (await this.kind(path)) === 'dir';
    },
    async list(path) {
      const prefix = `${key(path)}\\`;
      const out = new Map();
      for (const [k, entry] of files) {
        if (!k.startsWith(prefix)) continue;
        const rest = entry.path.slice(prefix.length);
        const cut = rest.indexOf('\\');
        const name = cut < 0 ? rest : rest.slice(0, cut);
        out.set(name.toLowerCase(), {name, dir: cut >= 0});
      }
      return [...out.values()];
    },
    async mkdirs() {
      return true;
    },
    async remove(path) {
      files.delete(key(path));
      return true;
    },
    async removeDir() {
      return true;
    },
    async stat(path) {
      const entry = files.get(key(path));
      if (entry === undefined) throw new Error(`אין קובץ ${path}`);
      return {size: entry.text.length, modified: 0};
    },
    async rename(from, to) {
      const entry = files.get(key(from));
      if (entry === undefined) throw new Error(`אין קובץ ${from}`);
      files.delete(key(from));
      files.set(key(to), {path: trim(to), text: entry.text});
      return true;
    },
    async copy(from, to) {
      const entry = files.get(key(from));
      if (entry === undefined) throw new Error(`אין קובץ ${from}`);
      files.set(key(to), {path: trim(to), text: entry.text});
      return true;
    },
  };
}

/** רשומת תוסף בצורת `/api/plugins`. בלי [trust] — כמו האתר של היום. */
const apiPlugin = ({id = 'p', name = 'תוסף', version = '3.0.0',
                    trust = null} = {}) => ({
  id,
  name,
  version,
  versions: [{
    version,
    downloadUrl: `/plugins/${id}-${version}.otzplugin`,
    isLatest: true,
  }],
  ...(trust ?? {}),
});

function fakeClient(fs, remote) {
  return {
    baseUrl: 'https://otzaria.org',
    downloads: 0,
    async fetchCatalog() {
      return remote.plugins;
    },
    async fetchStoreHome() {
      return {settings: {}, categories: []};
    },
    async fetchCategory() {
      return {slug: '', name: '', plugins: []};
    },
    async downloadAsset(url, destPathNoExt, preferredExt = '') {
      this.downloads++;
      const path = `${destPathNoExt}${preferredExt}`;
      await fs.writeText(path, 'בייטים');
      return {path, ext: preferredExt, size: 6, originalName: null};
    },
  };
}

const io = {
  stat: async () => {
    throw new Error('אין ZIP');
  },
  readBase64: async () => {
    throw new Error('אין ZIP');
  },
};

const ARCHIVE = 'C:\\Data\\plugins\\p\\plugin-3.0.0.otzplugin';
const SIDECAR = `${ARCHIVE}.otztrust`;

// ── המודל ────────────────────────────────────────────────────────────────────

describe('StorePlugin — שדות האמון', () => {
  it('אתר ישן: אין סימונים, והקטלוג נכתב בלי השדות', () => {
    const plugin = StorePlugin.fromApi(apiPlugin(), 'https://otzaria.org');
    assert.equal(plugin.trustMarksKnown, false);
    assert.equal(plugin.isVerified, false);
    assert.equal(plugin.trustToken, null);
    const json = plugin.toJSON();
    for (const field of ['isVerified', 'aiTorahContent', 'trustToken']) {
      assert.equal(field in json, false, field);
    }
    assert.equal(StorePlugin.fromJson(json).trustMarksKnown, false);
  });

  it('אתר חדש: השדות נקראים ושורדים את הקטלוג', () => {
    const plugin = StorePlugin.fromApi(apiPlugin({trust: {
      isVerified: true, aiTorahContent: true, trustToken: TOKEN_A,
    }}), 'https://otzaria.org');
    const back = StorePlugin.fromJson(JSON.parse(JSON.stringify(plugin)));
    assert.equal(back.trustMarksKnown, true);
    assert.equal(back.isVerified, true);
    assert.equal(back.aiTorahContent, true);
    assert.equal(back.trustToken, TOKEN_A);
  });

  it('רק true מפורש נחשב true', () => {
    const plugin = StorePlugin.fromApi(apiPlugin({trust: {
      isVerified: 'true', aiTorahContent: 1,
    }}), '');
    assert.equal(plugin.isVerified, false);
    assert.equal(plugin.aiTorahContent, false);
    // `isVerified` שאינו בוליאני אינו עדות לאתר שמכיר את השדה.
    assert.equal(plugin.trustMarksKnown, false);
  });

  it('אסימון שאינו בצורה הצפויה אינו נשמר', () => {
    assert.equal(normalizeTrustToken(TOKEN_A), TOKEN_A);
    assert.equal(normalizeTrustToken(` ${TOKEN_A}\n`), TOKEN_A);
    assert.equal(normalizeTrustToken('no-dot'), null);
    assert.equal(normalizeTrustToken('a.b.c'), null);
    assert.equal(normalizeTrustToken('a+b.c/d'), null);
    assert.equal(normalizeTrustToken(`${'a'.repeat(1020)}.bbbb`), null);
    assert.equal(normalizeTrustToken(null), null);
    assert.equal(normalizeTrustToken(42), null);
  });

  it('withTrustFrom מחליף את סימוני האמון בלבד', () => {
    const old = new StorePlugin({id: 'p', version: '2.0.0'});
    const remote = new StorePlugin({id: 'p', version: '3.0.0', isVerified: true,
                                    trustMarksKnown: true, trustToken: TOKEN_A});
    const merged = old.withTrustFrom(remote);
    assert.equal(merged.version, '2.0.0');
    assert.equal(merged.isVerified, true);
    assert.equal(merged.trustToken, TOKEN_A);
  });
});

describe('סדר העדיפות של הנקודות והלשוניות', () => {
  const mark = (isVerified, aiTorahContent) =>
    trustMarkOf({isVerified, aiTorahContent});

  it('מאומת גובר על בינה מלאכותית', () => {
    assert.equal(mark(true, true), TrustMark.verified);
    assert.equal(mark(true, false), TrustMark.verified);
    assert.equal(mark(false, true), TrustMark.aiTorahContent);
    assert.equal(mark(false, false), TrustMark.none);
  });

  it('לשונית לפי isVerified בלבד', () => {
    assert.equal(sectionOf({isVerified: true}), StoreSection.verified);
    assert.equal(sectionOf({isVerified: false, aiTorahContent: true}),
                 StoreSection.independent);
  });

  it('די בתוסף אחד שהאתר סימן כדי להציג לשוניות', () => {
    assert.equal(hasTrustMarks([{trustMarksKnown: false}]), false);
    assert.equal(hasTrustMarks([{trustMarksKnown: false},
                                {trustMarksKnown: true}]), true);
  });
});

// ── קובץ ה-.otztrust ─────────────────────────────────────────────────────────

describe('syncTrustSidecar', () => {
  it('כותב, אינו כותב שוב קובץ זהה, מעדכן ומוחק', async () => {
    const fs = memoryFs({[ARCHIVE]: 'zip'});
    assert.equal(await syncTrustSidecar(fs, ARCHIVE, TOKEN_A), true);
    assert.equal(fs.text(SIDECAR), TOKEN_A);

    assert.equal(await syncTrustSidecar(fs, ARCHIVE, TOKEN_A), false);
    assert.equal(fs.writes.length, 1);

    assert.equal(await syncTrustSidecar(fs, ARCHIVE, TOKEN_B), true);
    assert.equal(fs.text(SIDECAR), TOKEN_B);

    assert.equal(await syncTrustSidecar(fs, ARCHIVE, null), true);
    assert.equal(fs.has(SIDECAR), false);
    assert.equal(await syncTrustSidecar(fs, ARCHIVE, null), false);
  });
});

describe('PluginMirrorStore — הקובץ נוסע עם הארכיון', () => {
  const pluginWith = (versions, trustToken = TOKEN_A) => new StorePlugin({
    id: 'p',
    trustToken,
    trustMarksKnown: true,
    localFiles: new Map(versions.map((v) => [v, new PluginLocalFile({
      relativePath: `p/plugin-${v}.otzplugin`, fileName: 'x', ext: '.otzplugin',
      size: 1,
    })])),
  });

  it('הגיזום שומר את הקובץ של ארכיון שנשאר ומוחק את של ארכיון שנגרע',
      async () => {
    const fs = memoryFs({
      'C:\\Data\\plugins\\p\\plugin-3.0.0.otzplugin': 'zip',
      'C:\\Data\\plugins\\p\\plugin-3.0.0.otzplugin.otztrust': TOKEN_A,
      'C:\\Data\\plugins\\p\\plugin-2.0.0.otzplugin': 'zip',
      'C:\\Data\\plugins\\p\\plugin-2.0.0.otzplugin.otztrust': TOKEN_A,
    });
    const store = new PluginMirrorStore(PATHS, fs);
    await store.pruneUnusedFiles(pluginWith(['3.0.0']));
    assert.equal(fs.has('C:\\Data\\plugins\\p\\plugin-3.0.0.otzplugin.otztrust'),
                 true);
    assert.equal(fs.has('C:\\Data\\plugins\\p\\plugin-2.0.0.otzplugin'), false);
    assert.equal(fs.has('C:\\Data\\plugins\\p\\plugin-2.0.0.otzplugin.otztrust'),
                 false);
  });

  it('syncTrustSidecars מדלג על ארכיון שאינו על הדיסק', async () => {
    const fs = memoryFs({'C:\\Data\\plugins\\p\\plugin-3.0.0.otzplugin': 'zip'});
    const store = new PluginMirrorStore(PATHS, fs);
    await store.syncTrustSidecars(pluginWith(['3.0.0', '2.0.0']));
    assert.equal(fs.text('C:\\Data\\plugins\\p\\plugin-3.0.0.otzplugin.otztrust'),
                 TOKEN_A);
    assert.equal(fs.has('C:\\Data\\plugins\\p\\plugin-2.0.0.otzplugin.otztrust'),
                 false);
  });
});

describe('PluginMirrorSync — קובצי האמון', () => {
  async function syncWith(fs, remote, options = {}) {
    const client = fakeClient(fs, remote);
    const sync = new PluginMirrorSync({
      client, store: new PluginMirrorStore(PATHS, fs), io,
    });
    const outcome = await sync.sync(options);
    return {client, outcome};
  }

  const verifiedRemote = (token) => ({plugins: [apiPlugin({trust: {
    isVerified: true, aiTorahContent: false, trustToken: token,
  }})]});

  it('כותב את הקובץ ליד הארכיון, ושומר את השדות בקטלוג', async () => {
    const fs = memoryFs();
    await syncWith(fs, verifiedRemote(TOKEN_A));
    assert.equal(fs.text(SIDECAR), TOKEN_A);
    const saved = JSON.parse(fs.text(PATHS.catalogPath)).plugins[0];
    assert.equal(saved.isVerified, true);
    assert.equal(saved.aiTorahContent, false);
    assert.equal(saved.trustToken, TOKEN_A);
  });

  it('אסימון שהתחלף מתעדכן בלי להוריד את הארכיון שוב', async () => {
    const fs = memoryFs();
    await syncWith(fs, verifiedRemote(TOKEN_A));
    const {client} = await syncWith(fs, verifiedRemote(TOKEN_B));
    assert.equal(client.downloads, 0);
    assert.equal(fs.text(SIDECAR), TOKEN_B);
  });

  it('אסימון שנעלם מהאתר מוחק את הקובץ', async () => {
    const fs = memoryFs();
    await syncWith(fs, verifiedRemote(TOKEN_A));
    await syncWith(fs, verifiedRemote(null));
    assert.equal(fs.has(SIDECAR), false);
    assert.equal(fs.has(ARCHIVE), true);
  });

  it('אתר ישן: אין קובץ, והקטלוג נשאר בלי השדות', async () => {
    const fs = memoryFs();
    await syncWith(fs, {plugins: [apiPlugin()]});
    assert.equal(fs.has(ARCHIVE), true);
    assert.equal(fs.has(SIDECAR), false);
    const saved = JSON.parse(fs.text(PATHS.catalogPath)).plugins[0];
    assert.equal('isVerified' in saved, false);
  });

  it('סנכרון שבוטל עדיין לוקח את סימוני האמון מהאתר', async () => {
    const fs = memoryFs();
    await syncWith(fs, verifiedRemote(TOKEN_A));
    // גרסה חדשה באתר, והסנכרון מבוטל לפני שהיא יורדת.
    const remote = {plugins: [apiPlugin({version: '4.0.0', trust: {
      isVerified: false, aiTorahContent: true, trustToken: TOKEN_B,
    }})]};
    await syncWith(fs, remote, {isCancelled: () => true});
    const saved = JSON.parse(fs.text(PATHS.catalogPath)).plugins[0];
    assert.equal(saved.version, '3.0.0', 'הרשומה הקודמת נשמרת');
    assert.equal(saved.isVerified, false);
    assert.equal(saved.aiTorahContent, true);
    assert.equal(fs.text(SIDECAR), TOKEN_B);
  });
});

// ── מסירה לאוצריא ────────────────────────────────────────────────────────────

describe('PluginsManager — הקובץ ליד הנתיב שנמסר לאוצריא', () => {
  function managerWith(fs) {
    const opened = [];
    const manager = new PluginsManager({
      paths: PATHS,
      fs,
      net: {
        async get() {
          throw new Error('אין רשת');
        },
        async download(url, destPath) {
          await fs.writeText(destPath, 'בייטים');
          return {status: 200, size: 6,
                  contentType: 'application/octet-stream'};
        },
      },
      sys: {openUrl: async (url) => opened.push(url), launch: async () => true},
      env: {},
      otzariaLaunchPath: async () => null,
    });
    return {manager, opened};
  }

  const catalogPlugin = (trust) => new StorePlugin({
    id: 'p',
    name: 'תוסף',
    version: '3.0.0',
    remoteDownloadUrl: 'https://otzaria.org/plugins/p-3.0.0.otzplugin',
    localFiles: new Map([['3.0.0', new PluginLocalFile({
      relativePath: 'p/plugin-3.0.0.otzplugin', fileName: 'p.otzplugin',
      ext: '.otzplugin', size: 6,
    })]]),
    ...trust,
  });

  it('ההתקנה מוסרת את הארכיון שבמראה, והקובץ יושב לידו', async () => {
    // הסנכרון לא הספיק לכתוב את הקובץ — ההתקנה משלימה אותו מהקטלוג.
    const fs = memoryFs({[ARCHIVE]: 'zip'});
    const {manager, opened} = managerWith(fs);
    const result = await manager.install(catalogPlugin({
      isVerified: true, trustMarksKnown: true, trustToken: TOKEN_A,
    }), null);
    assert.equal(result.success, true, result.error);
    assert.deepEqual(opened, [installLocalUrl(ARCHIVE)]);
    assert.equal(fs.text(SIDECAR), TOKEN_A);
  });

  it('קטלוג שהאתר אמר בו "אין אסימון" מוחק קובץ ישן', async () => {
    const fs = memoryFs({[ARCHIVE]: 'zip', [SIDECAR]: TOKEN_A});
    const {manager} = managerWith(fs);
    await manager.install(catalogPlugin({trustMarksKnown: true}), null);
    assert.equal(fs.has(SIDECAR), false);
  });

  it('קטלוג מאתר ישן אינו נוגע בקובץ קיים', async () => {
    const fs = memoryFs({[ARCHIVE]: 'zip', [SIDECAR]: TOKEN_A});
    const {manager} = managerWith(fs);
    await manager.install(catalogPlugin({}), null);
    assert.equal(fs.text(SIDECAR), TOKEN_A);
  });

  it('ארכיון שחסר ומורד בזמן ההתקנה מקבל את הקובץ מיד', async () => {
    const fs = memoryFs({[PATHS.catalogPath]: JSON.stringify(
        new PluginCatalog({plugins: []}).toJSON())});
    const {manager} = managerWith(fs);
    const plugin = catalogPlugin({trustMarksKnown: true, trustToken: TOKEN_A})
        .copyWith({localFiles: new Map()});
    const result = await manager.install(plugin, null);
    assert.equal(result.success, true, result.error);
    assert.equal(fs.text(SIDECAR), TOKEN_A);
  });

  it('"שמירת קובץ" כותבת את הקובץ גם ליד היעד', async () => {
    const fs = memoryFs({[ARCHIVE]: 'zip'});
    const {manager} = managerWith(fs);
    const dest = 'E:\\usb\\תוסף.otzplugin';
    const result = await manager.saveCopy(catalogPlugin({
      trustMarksKnown: true, trustToken: TOKEN_A,
    }), dest, null);
    assert.equal(result.success, true, result.error);
    assert.equal(fs.text(`${dest}.otztrust`), TOKEN_A);
  });
});

// ── הבדיקה ברשת ──────────────────────────────────────────────────────────────

describe('comparePeek — רק סימוני האמון השתנו', () => {
  it('מדווח עדכון, כי המחשב המנותק לומד עליהם רק מהכונן', () => {
    const local = new PluginCatalog({plugins: [StorePlugin.fromApi(
        apiPlugin(), 'https://otzaria.org').copyWith({
      localFiles: new Map([['3.0.0', new PluginLocalFile({
        relativePath: 'p/plugin-3.0.0.otzplugin', fileName: 'x', ext: '', size: 1,
      })]]),
    })]});
    const remote = [apiPlugin({trust: {isVerified: true, trustToken: TOKEN_A}})];
    const status = comparePeek({
      remote, local, baseUrl: 'https://otzaria.org',
      presentBuilds: new Map([['p', new Set(['3.0.0'])]]),
    });
    assert.deepEqual(status.trustChangedPlugins, ['תוסף']);
    assert.equal(status.updatedCount, 0);
    assert.equal(status.hasUpdates, true);

    const same = comparePeek({
      remote: [apiPlugin()], local, baseUrl: 'https://otzaria.org',
      presentBuilds: new Map([['p', new Set(['3.0.0'])]]),
    });
    assert.equal(same.hasUpdates, false);
  });
});

// ── הבקר: הלשוניות ───────────────────────────────────────────────────────────

describe('StoreController — הלשוניות', () => {
  const plugin = (id, {isVerified = false, aiTorahContent = false,
                       known = true, tags = [], installed = null} = {}) =>
    ({plugin: new StorePlugin({
      id, name: `תוסף ${id}`, version: '2.0.0', tags, manifestId: id,
      isVerified, aiTorahContent, trustMarksKnown: known,
    }), installed});

  async function controllerWith(entries) {
    const installed = new Map();
    for (const entry of entries) {
      if (entry.installed !== null) installed.set(entry.plugin.id, entry.installed);
    }
    const controller = new StoreController({
      manager: {
        load: async () => ({
          catalog: new PluginCatalog({plugins: entries.map((e) => e.plugin)}),
          installed,
          pluginsDir: PATHS.pluginsDir,
        }),
      },
      probe: {version: null},
      releaseClient: null,
    });
    await controller.load();
    return controller;
  }

  const ids = (plugins) => plugins.map((p) => p.id);

  it('אתר ישן: אין לשוניות, אין נקודות, וכל התוספים מוצגים', async () => {
    const c = await controllerWith([plugin('a', {known: false}),
                                    plugin('b', {known: false})]);
    assert.equal(c.hasTrustMarks, false);
    assert.deepEqual(ids(c.plugins), ['a', 'b']);
    assert.equal(c.trustMarkOf(c.plugins[0]), TrustMark.none);
    assert.deepEqual(c.trustMarksInView, []);
    assert.equal(c.otherSectionUpdatableCount, 0);
  });

  it('"הרחבות לאוצריא" פתוחה כברירת מחדל ומסננת', async () => {
    const c = await controllerWith([
      plugin('v', {isVerified: true, aiTorahContent: true}),
      plugin('ai', {aiTorahContent: true}),
      plugin('x'),
    ]);
    assert.equal(c.section, StoreSection.verified);
    assert.deepEqual(ids(c.plugins), ['v']);
    assert.deepEqual(c.trustMarksInView, [TrustMark.verified]);

    c.setSection(StoreSection.independent);
    assert.deepEqual(ids(c.plugins), ['ai', 'x']);
    assert.deepEqual(c.trustMarksInView, [TrustMark.aiTorahContent]);
    assert.equal(c.hiddenCount, 0, 'הלשונית אינה "הסתרה בגלל תאימות"');
  });

  it('דף פרטים נפתח גם לתוסף מהלשונית השנייה', async () => {
    const c = await controllerWith([plugin('v', {isVerified: true}),
                                    plugin('x')]);
    assert.equal(c.byId('x')?.id, 'x');
  });

  it('"עדכון הכל" חל על הלשונית הפתוחה, והשנייה נספרת בנפרד', async () => {
    const c = await controllerWith([
      plugin('v', {isVerified: true, installed: '1.0.0'}),
      plugin('x', {installed: '1.0.0'}),
      plugin('y', {installed: '1.0.0'}),
    ]);
    assert.equal(c.statusOf(c.byId('x')), InstallStatus.updateAvailable);
    assert.deepEqual(ids(c.updatablePlugins), ['v']);
    assert.equal(c.otherSectionUpdatableCount, 2);
    c.setSection(StoreSection.independent);
    assert.deepEqual(ids(c.updatablePlugins), ['x', 'y']);
    assert.equal(c.otherSectionUpdatableCount, 1);
  });

  it('תגית שאין לה תוספים בלשונית החדשה מתאפסת', async () => {
    const c = await controllerWith([
      plugin('v', {isVerified: true, tags: ['לימוד']}),
      plugin('x', {tags: ['כלים']}),
    ]);
    c.setTagFilter('לימוד');
    c.setSection(StoreSection.independent);
    assert.equal(c.tagFilter, null);
  });

  it('חיפוש בלי תוצאות מצביע על התאמות בלשונית השנייה', async () => {
    const c = await controllerWith([plugin('v', {isVerified: true}),
                                    plugin('x')]);
    c.setHideInstalled(false);
    assert.equal(c.otherSectionMatchCount('תוסף x'), 1);
    assert.equal(c.otherSectionMatchCount('אין כזה'), 0);
  });
});

// ── הנוסח הקבוע ──────────────────────────────────────────────────────────────

describe('הנוסח שהוחלט בפורום', () => {
  it('זהה מילה במילה לאתר ולאוצריא', () => {
    assert.equal(S.trust.sectionVerifiedTitle, 'הרחבות לאוצריא');
    assert.equal(S.trust.sectionVerifiedSubtitle,
                 'תוספים שצוות אוצריא בדק ואישר.');
    assert.equal(S.trust.sectionIndependentTitle, 'תוספים עצמאיים');
    assert.equal(S.trust.independentPluginsNotice,
        'תוספים אלה אינם חלק מאוצריא: הם פותחו בידי מפתחים עצמאיים, ' +
        'והאחריות עליהם מוטלת על מפתחיהם. התקנת תוספים רבים עלולה לפגוע ' +
        'בנוחות השימוש — התקינו רק את מה שאתם צריכים.');
    assert.equal(S.trust.verifiedLabel, 'אומת ואושר על ידי אוצריא');
    assert.equal(S.trust.aiTorahLabel,
                 'תוכן תורני שנכתב בבינה מלאכותית ולא אומת');
  });
});
