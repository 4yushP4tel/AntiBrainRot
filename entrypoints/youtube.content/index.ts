import './hide.css';
import { defineContentScript } from '#imports';
import type { ContentConfig } from '@/types/content';

export default defineContentScript({
  matches: ['*://*.youtube.com/*'],
  runAt: 'document_start',
  main() {
    const config: Partial<ContentConfig> = {};
    console.debug('[abr] content script loaded', config);
  },
});
