const {defineConfig}=require('@playwright/test');

module.exports=defineConfig({
  testDir:'./tests',
  timeout:45000,
  expect:{timeout:8000},
  retries:0,
  workers:1,
  reporter:[['list']],
  use:{
    baseURL:'http://127.0.0.1:4173',
    headless:true,
    trace:'retain-on-failure',
    screenshot:'only-on-failure',
    video:'off'
  },
  webServer:{
    command:'python3 -m http.server 4173 --directory ..',
    url:'http://127.0.0.1:4173',
    reuseExistingServer:false,
    timeout:15000
  }
});
