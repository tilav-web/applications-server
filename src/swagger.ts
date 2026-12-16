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
 * Ikkalasi ham faqat faol sessiyali SUPER_ADMIN/ADMIN (yoki root) uchun ochiq.
 * `ENABLE_SWAGGER=false` bo'lsa umuman ulanmaydi.
 */
export function setupSwagger(app: NestExpressApplication): void {
  if (process.env.ENABLE_SWAGGER === 'false') return;
  const logger = new Logger('Swagger');

  const authService = app.get(AuthService, { strict: false });
  app.use(
    [`/${DOCS_PATH}`, `/${DOCS_PATH}-json`, `/${DOCS_PATH}-yaml`],
    (req: Request, res: Response, next: NextFunction) => {
      authService
        .verifyActiveAccessRequest(req)
        .then((user) => {
          if (user && (user.is_root || ADMIN_ROLES.has(String(user.role)))) {
            // Helmet'ning standart CSP'si `upgrade-insecure-requests` qo'shadi — HTTP'da (LAN) brauzer
            // Swagger JS/CSS'ni https:// ga majburan o'tkazib, sahifa bo'sh qoladi.
            res.setHeader('Content-Security-Policy', SWAGGER_CSP);
            next();
            return;
          }
          res
            .status(user ? 403 : 401)
            .type('text/plain; charset=utf-8')
            .send(
              user
                ? 'API hujjatlari faqat administratorlar uchun.'
                : "Avval tizimga administrator sifatida kiring, so'ng sahifani yangilang.",
            );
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
