import { defineConfig } from "@playwright/test";
export default defineConfig({ testMatch: "**/tests/*.e2e.ts", workers: 1 });
