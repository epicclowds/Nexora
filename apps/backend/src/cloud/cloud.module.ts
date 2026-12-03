import { Global, Module } from '@nestjs/common';
import { PluginAuthGuard } from '../plugin-api/plugin-auth.guard';
import { CloudController, CloudLifecycleController, CloudRegistrationController } from './cloud.controller';
import { CloudService } from './cloud.service';

/** Server groups and dynamic cloud instances. Global: plugin endpoints consult group policies. */
@Global()
@Module({
  controllers: [CloudController, CloudRegistrationController, CloudLifecycleController],
  providers: [CloudService, PluginAuthGuard],
  exports: [CloudService],
})
export class CloudModule {}
