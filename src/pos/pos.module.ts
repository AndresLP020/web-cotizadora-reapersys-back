import { Module } from '@nestjs/common';
import { PosAdminController } from './pos-admin.controller';
import { PosPlatformService } from './pos-platform.service';

/** Administración de los negocios del punto de venta desde el panel (la API del POS se monta en pos.bootstrap.ts). */
@Module({
  controllers: [PosAdminController],
  providers: [PosPlatformService],
  exports: [PosPlatformService],
})
export class PosModule {}
