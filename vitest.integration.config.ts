import { defineConfig } from 'vitest/config';
// يعمل على المحاكي فقط (VITE_EMULATOR=1) ولا يلمس قاعدة الإنتاج
export default defineConfig({ test: { include: ['tests/integration/**/*.test.ts'], env: { VITE_EMULATOR: '1' }, testTimeout: 30000, fileParallelism: false } });
