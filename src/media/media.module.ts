import { Module } from '@nestjs/common';
import { BusinessesModule } from '../businesses/businesses.module';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';
import { StorageModule } from './storage.module';

@Module({
  imports: [BusinessesModule, StorageModule],
  controllers: [MediaController],
  providers: [MediaService],
})
export class MediaModule {}
