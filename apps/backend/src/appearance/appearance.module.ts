import { Module } from '@nestjs/common';
import { AppearanceController, DashboardLayoutController } from './appearance.controller';
import { AppearanceService } from './appearance.service';

@Module({ controllers: [AppearanceController, DashboardLayoutController], providers: [AppearanceService] })
export class AppearanceModule {}
