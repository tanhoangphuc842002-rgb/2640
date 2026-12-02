const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const browser = await chromium.launch({ executablePath: process.argv[2], headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    async function setup(version, saved) {
      await page.goto(pathToFileURL(path.join(__dirname, 'index.html')).href);
      await page.evaluate(async ({ version, saved }) => {
        const gatt = { connected: true }, transcript = [];
        let response, location = saved, parts = [], fail = false;
        const chr = {
          writeValueWithResponse: async data => {
            let a = Array.from(data);
            if (a.length > 20) throw Error('ATT write exceeded 20 bytes');
            if (a[0] === 0xa9) {
              if (a[2] === 0) parts = [];
              if (a[2] !== parts.length) throw Error('Out-of-order fragment');
              parts.push(...a.slice(4)); transcript.push(['fragment',a[2],a.length]);
              if (parts.length < a[3]) return;
              a = parts.slice();
            }
            if (a[0] === 16) { transcript.push(['mode',a[9]]); return; }
            const [family, group, op, seq] = a;
            if (family !== 0xa8 || group !== 0x48) throw Error('Unexpected packet '+a);
            const b = new Uint8Array(op === 0 ? 18 : 7);
            b.set([family, group, op, seq, 0]);
            if (op === 0) {
              b.set([version,1,1],5);
              const dv = new DataView(b.buffer);
              dv.setUint32(11,AHT55Bundle.crc,true); dv.setUint16(15,AHT55Bundle.size,true);
            } else if (op === 9) {
              if (version < 57) throw Error('Unintended write to old firmware');
              const submitted = new TextDecoder('utf-8',{ fatal:true }).decode(Uint8Array.from(a.slice(4)));
              if (fail) { b[4]=2; transcript.push(['writeError',submitted]); }
              else { location=submitted; transcript.push(['write',location]); }
            } else if (op === 10) {
              if (version < 57) throw Error('Unintended read from old firmware');
              const raw = new TextEncoder().encode(location), offset=a[4];
              b[5]=offset; b[6]=raw.length;
              response = new DataView(Uint8Array.from([...b,...raw.slice(offset,offset+13)]).buffer);
              transcript.push(['read',offset]);
              return;
            } else throw Error('Unexpected op '+op);
            response = new DataView(b.buffer);
          },
          readValue: async () => response
        };
        gattServer = gatt;
        epdService = { getCharacteristic: async () => chr };
        bleDevice = { name: 'C26_TEST' };
        if (!await AHT48.attach(epdService,gatt)) throw Error('No sensor attached');
        etagFnEnable(true);
        EpdLibrary.refresh();
        window.locationWrites = () => transcript.slice();
        window.failLocation = () => { fail=true; };
      }, { version, saved });
    }
    const card=page.locator('[data-face="clock10"]');
    const picker=page.locator('#library-location-picker');
    const clear=page.locator('#library-location-clear');
    const apply=page.locator('#library-apply');
    const status=page.locator('#library-location-status');
    const notice=page.locator('#library-notice');
    await setup(57,'TP. Hồ Chí Minh');
    await card.click();
    await page.waitForFunction(()=>document.querySelector('[data-face="clock10"] img')?.naturalWidth===400);
    assert.equal(await picker.inputValue(),'TP. Hồ Chí Minh');
    assert.equal(await picker.locator('optgroup option').count(),34);
    assert.equal(await picker.locator('optgroup option').evaluateAll(els=>els.every(e=>new TextEncoder().encode(e.value).length<=19)),true);
    assert.deepEqual(await page.evaluate(()=>locationWrites()),[['read',0],['read',13]]);
    await clear.click();
    await page.waitForFunction(()=>document.getElementById('library-location-status').textContent.includes('Không hiển thị'));
    assert.equal(await picker.inputValue(),'');
    assert.equal(await clear.isDisabled(),true);
    assert.deepEqual((await page.evaluate(()=>locationWrites())).slice(-1),[['write','']]);
    await picker.selectOption('TP. Hồ Chí Minh');
    await apply.click();
    await page.waitForFunction(()=>locationWrites().some(([type,mode])=>type==='mode'&&mode===11));
    assert.deepEqual((await page.evaluate(()=>locationWrites())).slice(-4),[
      ['fragment',0,20],['fragment',16,10],['write','TP. Hồ Chí Minh'],['mode',11]
    ]);
    await status.getByText('Đã lưu: TP. Hồ Chí Minh').waitFor();
    await page.evaluate(()=>failLocation());
    await picker.selectOption('Đà Nẵng');
    await apply.click();
    await page.waitForFunction(()=>document.getElementById('library-notice').dataset.state==='error');
    assert.match(await notice.textContent(),/Chưa ghi được/);
    assert.equal((await page.evaluate(()=>locationWrites())).filter(([type])=>type==='mode').length,1);
    assert.equal(await picker.inputValue(),'Đà Nẵng');
    await setup(56,'');
    assert.equal(await card.count(),0);
    assert.equal(await picker.isVisible(),false);
    assert.deepEqual(await page.evaluate(()=>locationWrites()),[]);
    assert.deepEqual(errors,[]);
    console.log('PASS V57: existing location, clear ACK, 34 entries, long name ATT20, mode 11, failed save, V56 excluded');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
