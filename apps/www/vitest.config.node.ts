import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// The React client (src/client) in jsdom, not the Workers pool: its tests render pages and
// mock `fetch`, so they need a DOM and nothing from workerd. The worker's own tests stay
// under vitest.config.ts.
export default defineConfig({
	plugins: [react()],
	resolve: {
		alias: { '@': fileURLToPath(new URL('./src/client', import.meta.url)) },
	},
	test: {
		name: 'www-client',
		environment: 'jsdom',
		include: ['src/client/**/*.test.{ts,tsx}'],
		setupFiles: ['./src/client/test/setup.ts'],
		// whole-app tests (the staff shell, user typing) take a few seconds each under a parallel run
		testTimeout: 15_000,
		css: false,
	},
})
