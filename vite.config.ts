import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv, type Plugin} from 'vite';

const GEMINI_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent';

function localGeminiApiProxy(apiKey: string): Plugin {
  return {
    name: 'local-gemini-api-proxy',
    configureServer(server) {
      server.middlewares.use('/api/gemini', async (req, res) => {
        const method = req.method?.toUpperCase() ?? 'GET';
        if (method === 'GET') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              available: Boolean(apiKey),
              model: 'gemini-3.8-flash',
            }),
          );
          return;
        }

        if (method !== 'POST') {
          res.statusCode = 405;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({error: 'Method not allowed'}));
          return;
        }

        if (!apiKey) {
          res.statusCode = 503;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              error: 'GEMINI_API_KEY is not configured in local env.',
            }),
          );
          return;
        }

        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }

        let body: {
          prompt?: string;
          inlineData?: {data: string; mimeType: string};
          temperature?: number;
        };
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({error: 'Invalid JSON body.'}));
          return;
        }

        if (!body.prompt || typeof body.prompt !== 'string') {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({error: 'prompt is required.'}));
          return;
        }

        const parts: Array<Record<string, unknown>> = [];
        if (body.inlineData?.data && body.inlineData?.mimeType) {
          parts.push({
            inlineData: {
              data: body.inlineData.data,
              mimeType: body.inlineData.mimeType,
            },
          });
        }
        parts.push({text: body.prompt});

        try {
          const upstream = await fetch(
            `${GEMINI_ENDPOINT}?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              headers: {'Content-Type': 'application/json'},
              body: JSON.stringify({
                contents: [{parts}],
                generationConfig: {
                  responseMimeType: 'application/json',
                  maxOutputTokens: 2048,
                  thinkingConfig: {
                    thinkingLevel: 'low',
                  },
                  temperature:
                    typeof body.temperature === 'number' ? body.temperature : 0.2,
                },
              }),
            },
          );

          if (!upstream.ok) {
            const errText = await upstream.text().catch(() => '');
            res.statusCode = upstream.status;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                error: `Gemini API error (${upstream.status})`,
                detail: errText.slice(0, 300),
              }),
            );
            return;
          }

          const data = (await upstream.json()) as {
            candidates?: Array<{
              content?: {parts?: Array<{text?: string; thought?: boolean}>};
            }>;
          };
          const responseParts = data.candidates?.[0]?.content?.parts ?? [];
          const nonThoughtText = responseParts
            .filter((p) => !p.thought && typeof p.text === 'string')
            .map((p) => p.text ?? '')
            .join('')
            .trim();
          const text =
            nonThoughtText ||
            responseParts.map((p) => p.text ?? '').join('').trim();

          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({text}));
        } catch (err) {
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              error:
                err instanceof Error ? err.message : 'Upstream Gemini proxy error',
            }),
          );
        }
      });
    },
  };
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), '');
  const rawKey = env.GEMINI_API_KEY?.trim() ?? '';
  const apiKey = rawKey && rawKey !== 'MY_GEMINI_API_KEY' ? rawKey : '';

  return {
    plugins: [react(), tailwindcss(), localGeminiApiProxy(apiKey)],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
