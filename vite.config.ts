import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    allowedHosts: ['soundtube.local', 'common-ground.local'],
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4174',
        configure(proxy) {
          proxy.on('proxyReq', (proxyReq, req) => {
            // The API sees the proxy on loopback, so forward the browser's
            // actual connection addresses for the host-only party claim.
            proxyReq.setHeader('x-party-client-address', req.socket.remoteAddress ?? '')
            proxyReq.setHeader('x-party-server-address', req.socket.localAddress ?? '')
          })
        },
      },
    },
  },
})
