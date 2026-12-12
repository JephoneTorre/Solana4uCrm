import {defineConfig} from '@playwright/test';

export default defineConfig({
  testDir:'./tests/ui',
  workers:1,
  globalSetup:'./tests/ui/setup.ts',
  use:{
    baseURL:'http://127.0.0.1:'+(process.env.PLAYWRIGHT_CRM_PORT ?? '3225'),
    browserName:'chromium',
    launchOptions:{executablePath:process.env.PLAYWRIGHT_CHROME_EXECUTABLE},
  },
  projects:[
    {name:'desktop',use:{viewport:{width:1440,height:900}}},
    {name:'phone',use:{viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2}},
  ]
});
