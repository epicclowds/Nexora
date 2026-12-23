import { Global, Module } from '@nestjs/common';
import { PluginAuthGuard } from '../plugin-api/plugin-auth.guard';
import { MonitoringController, PluginLogsController } from './monitoring.controller';
import { MonitoringService } from './monitoring.service';

/** Chat and command logs. Global: heartbeats carry the logging policy, maintenance applies the retention. */
@Global()
@Module({ controllers: [MonitoringController, PluginLogsController], providers: [MonitoringService, PluginAuthGuard], exports: [MonitoringService] })
export class MonitoringModule {}
