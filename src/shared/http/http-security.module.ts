import { Module } from '@nestjs/common';
import { APP_GUARD, DiscoveryModule } from '@nestjs/core';
import { OriginGuard } from './origin.guard';
import { PathParamsGuard } from './path-params.guard';
import { SiteRouteRegistry } from './site-routes.registry';

/** Proteções HTTP transversais, aplicadas a toda rota. */
@Module({
  imports: [DiscoveryModule],
  providers: [
    // Antes da origem e da sessão: nada consulta o banco com o caminho recusado.
    { provide: APP_GUARD, useClass: PathParamsGuard },
    { provide: APP_GUARD, useClass: OriginGuard },
    SiteRouteRegistry,
  ],
  exports: [SiteRouteRegistry],
})
export class HttpSecurityModule {}
