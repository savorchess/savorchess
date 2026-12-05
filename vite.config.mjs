import { defineConfig } from 'vite';
import { createAuthRoutes } from './server/auth.mjs';

export default defineConfig({
  plugins: [{
    name: 'savorchess-auth',
    configureServer(server) {
      const auth = createAuthRoutes();
      server.middlewares.use((req, res, next) => {
        auth(req, res, () => { req.url = '/index.html'; })
          .then((handled) => { if (!handled || !res.writableEnded) next(); })
          .catch(next);
      });
    },
  }],
});
