import { defineBackground } from '#imports';
import { browser } from 'wxt/browser';
import type { BuildFlavor } from '@/types/settings';

const flavor = import.meta.env.MODE as BuildFlavor;

export default defineBackground({
  type: 'module',
  main() {
    console.log(`[abr] background started (mode: ${flavor}, id: ${browser.runtime.id})`);
  },
});
