import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { LeadsModule } from '../leads/leads.module';
import { DigitalDataModule } from './digital-data.module';
import { DigitalGiftsService } from './digital-gifts.service';
import { DigitalOrdersService } from './digital-orders.service';
import {
  DigitalAdminController,
  DigitalOrdersAdminController,
  DigitalOrdersController,
  LinkPreviewAdminController,
  NfcDesignsAdminController,
  NfcPricingAdminController,
  OccasionsAdminController,
  PublicDigitalController,
  PublicDigitalGiftsController,
  PublicNfcCardsController,
  PublicNfcController,
  PublicOccasionsController,
} from './digital.controller';
import { DigitalService } from './digital.service';
import { NfcCardsService } from './nfc-cards.service';
import { NfcService } from './nfc.service';
import { ProductImagesService } from './product-images.service';

/**
 * Productos digitales: detalles personalizables (plantillas con demo) y tarjetas NFC (diseños y
 * precios por cantidad). Los pedidos llegan al flujo de prospectos existente.
 */
@Module({
  imports: [DigitalDataModule, LeadsModule, BillingModule],
  controllers: [
    PublicDigitalController,
    PublicDigitalGiftsController,
    PublicOccasionsController,
    PublicNfcController,
    PublicNfcCardsController,
    DigitalOrdersController,
    DigitalAdminController,
    OccasionsAdminController,
    NfcDesignsAdminController,
    NfcPricingAdminController,
    LinkPreviewAdminController,
    DigitalOrdersAdminController,
  ],
  providers: [ProductImagesService, DigitalService, NfcService, DigitalOrdersService, DigitalGiftsService, NfcCardsService],
})
export class DigitalModule {}
