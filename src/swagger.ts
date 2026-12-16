import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';

import { Role } from './common/enums/role.enum';
import { AuthService } from './modules/auth/auth.service';

const DOCS_PATH = 'docs';
const ADMIN_ROLES = new Set<string>([Role.SUPER_ADMIN, Role.ADMIN]);
const SWAGGER_CSP =
  "default-src 'self'; base-uri 'self'; frame-ancestors 'self'; object-src 'none'; " +
  "img-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; " +
  "script-src 'self'; script-src-attr 'none'; connect-src 'self'";
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch,
  );
}

/** Swagger'ga kirish sahifasi — hodim login-paroli bilan mavjud `POST /auth/login` orqali kiradi. */
function loginPage(message: string): string {
  return `<!DOCTYPE html>
<html lang="uz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>UVD Applications API — kirish</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
    font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f4f5f7;color:#1f2328}
  form{width:100%;max-width:360px;background:#fff;border:1px solid #d8dee4;border-radius:10px;padding:28px}
  h1{margin:0 0 6px;font-size:20px}
  p{margin:0 0 20px;font-size:14px;color:#57606a;line-height:1.45}
  label{display:block;font-size:13px;font-weight:600;margin:0 0 6px}
  input{width:100%;padding:9px 11px;font-size:15px;border:1px solid #d0d7de;border-radius:6px;margin:0 0 14px}
  input:focus{outline:2px solid #0969da;outline-offset:-1px;border-color:#0969da}
  button{width:100%;padding:10px;font-size:15px;font-weight:600;color:#fff;background:#1f6feb;border:0;border-radius:6px;cursor:pointer}
  button:disabled{opacity:.6;cursor:wait}
  #error{min-height:20px;margin:12px 0 0;font-size:13px;color:#cf222e}
</style>
</head>
<body>
<form id="login" autocomplete="on">
  <h1>UVD Applications API</h1>
  <p>${escapeHtml(message)}</p>
  <label for="username">Login</label>
  <input id="username" name="username" autocomplete="username" required autofocus>
  <label for="password">Parol</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required>
  <button type="submit">Kirish</button>
  <div id="error" role="alert"></div>
</form>
<script src="./${DOCS_PATH}-login.js"></script>
</body>
</html>`;
}

const LOGIN_JS = `(function () {
  var form = document.getElementById('login');
  var errorBox = document.getElementById('error');
  var button = form.querySelector('button');
  // /api/docs -> /api ; mahalliy ishga tushirishda /docs -> ''
  var base = location.pathname.replace(/\\/${DOCS_PATH}\\/?$/, '');
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    errorBox.textContent = '';
    button.disabled = true;
    fetch(base + '/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: form.username.value.trim(), password: form.password.value })
    })
      .then(function (res) {
        if (res.ok) { location.reload(); return; }
        return res.json().catch(function () { return {}; }).then(function (body) {
          var msg = body && body.message;
          if (Array.isArray(msg)) msg = msg.join(', ');
          if (res.status === 429) msg = "Juda ko'p urinish. Bir daqiqadan so'ng qayta urinib ko'ring.";
          errorBox.textContent = msg || ('Kirib bo\\'lmadi (HTTP ' + res.status + ')');
          button.disabled = false;
        });
      })
      .catch(function () {
        errorBox.textContent = "Server bilan bog'lanib bo'lmadi.";
        button.disabled = false;
      });
  });
})();
`;

/**
 * Controllerlarda `@ApiTags` yo'q — har operatsiyani yo'lning birinchi segmenti bo'yicha
 * guruhlaymiz (`/applications/:id` -> `applications`), shunda UI'da modullar bo'yicha bo'linadi.
 */
function tagByFirstSegment(document: OpenAPIObject): void {
  for (const [routePath, item] of Object.entries(document.paths)) {
    const tag = routePath.split('/').find((s) => s && !s.startsWith('{')) ?? 'root';
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (op && (!op.tags || op.tags.length === 0)) op.tags = [tag];
    }
  }
}

/**
 * Swagger UI `/docs` (nginx orqali `/api/docs`) va JSON `/docs-json` da.
 * Ikkalasi ham faqat faol sessiyali SUPER_ADMIN/ADMIN (yoki root) uchun ochiq; kirmagan
 * foydalanuvchiga `/docs` da login formasi ko'rsatiladi.
 * `ENABLE_SWAGGER=false` bo'lsa umuman ulanmaydi.
 */
export function setupSwagger(app: NestExpressApplication): void {
  if (process.env.ENABLE_SWAGGER === 'false') return;
  const logger = new Logger('Swagger');

  const authService = app.get(AuthService, { strict: false });

  // Login formasining skripti (CSP inline skriptga ruxsat bermaydi). Himoyasiz — ichida maxfiy narsa yo'q.
  app.use(`/${DOCS_PATH}-login.js`, (_req: Request, res: Response) => {
    res.setHeader('Content-Security-Policy', SWAGGER_CSP);
    res.type('application/javascript; charset=utf-8').send(LOGIN_JS);
  });

  app.use(
    [`/${DOCS_PATH}`, `/${DOCS_PATH}-json`, `/${DOCS_PATH}-yaml`],
    (req: Request, res: Response, next: NextFunction) => {
      authService
        .verifyActiveAccessRequest(req)
        .then((user) => {
          // Helmet'ning standart CSP'si `upgrade-insecure-requests` qo'shadi — HTTP'da (LAN) brauzer
          // Swagger JS/CSS'ni https:// ga majburan o'tkazib, sahifa bo'sh qoladi.
          res.setHeader('Content-Security-Policy', SWAGGER_CSP);
          if (user && (user.is_root || ADMIN_ROLES.has(String(user.role)))) {
            next();
            return;
          }
          const status = user ? 403 : 401;
          const message = user
            ? `"${user.username}" akkauntida API hujjatlariga ruxsat yo'q. Administrator login'i bilan kiring.`
            : "API hujjatlarini ko'rish uchun administrator login-paroli bilan kiring.";
          const isDocsPage =
            req.baseUrl === `/${DOCS_PATH}` && (req.path === '/' || req.path === '');
          if (req.method === 'GET' && isDocsPage) {
            res.status(status).type('text/html; charset=utf-8').send(loginPage(message));
            return;
          }
          res.status(status).type('text/plain; charset=utf-8').send(message);
        })
        .catch(next);
    },
  );

  const config = new DocumentBuilder()
    .setTitle('UVD Applications API')
    .setDescription(
      "Barcha REST endpointlar. Brauzerdagi sessiya cookie'si avtomatik yuboriladi; " +
        'tashqi mijozlar uchun `Authorization: Bearer <access_token>`.',
    )
    .setVersion(process.env.npm_package_version ?? '1.0')
    .addServer(process.env.SWAGGER_SERVER_URL ?? '/api')
    .addCookieAuth('access_token')
    .addBearerAuth()
    .addSecurityRequirements('cookie')
    .addSecurityRequirements('bearer')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  tagByFirstSegment(document);

  SwaggerModule.setup(DOCS_PATH, app, document, {
    customSiteTitle: 'UVD Applications API',
    swaggerOptions: {
      persistAuthorization: true,
      docExpansion: 'none',
      tagsSorter: 'alpha',
      operationsSorter: 'alpha',
      withCredentials: true,
    },
  });

  logger.log(`Swagger: /${DOCS_PATH} (${Object.keys(document.paths).length} ta yo'l)`);
}
