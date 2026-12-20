import { defineBackground } from '#imports';
import { browser } from 'wxt/browser';
import { parseFlavor } from '@/lib/core/constants';

const flavor = parseFlavor(import.meta.env.MODE);

export default defineBackground({
  type: 'module',
  main() {
    console.log(`[abr] background started (mode: ${flavor}, id: ${browser.runtime.id})`);
  },
});
