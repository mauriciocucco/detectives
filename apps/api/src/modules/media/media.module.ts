import { Module } from "@nestjs/common";

import { CasesModule } from "../cases/cases.module";
import { DatabaseModule } from "../database/database.module";
import { CloudinaryMediaStorageService } from "./cloudinary-media-storage.service";
import { LocalMediaStorageService } from "./local-media-storage.service";
import { MediaController } from "./media.controller";
import { MediaRepository } from "./media.repository";
import { MediaStorageRegistryService } from "./media-storage-registry.service";
import { MediaService } from "./media.service";

@Module({
  imports: [CasesModule, DatabaseModule],
  controllers: [MediaController],
  providers: [
    CloudinaryMediaStorageService,
    LocalMediaStorageService,
    MediaRepository,
    MediaStorageRegistryService,
    MediaService,
  ],
  exports: [MediaService],
})
export class MediaModule {}
