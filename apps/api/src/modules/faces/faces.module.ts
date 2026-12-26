import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/index.js';
import { CropFace } from './crop-face.js';
import { FACE_ENGINE, OnnxFaceEngine } from './engine/face-engine.js';
import { FaceJobs } from './face-jobs.js';
import { FacesController } from './faces.controller.js';
import { FacesSafetyNet } from './faces-safety-net.js';
import { FacesService } from './faces.service.js';
import { FindFaces } from './find-faces.js';
import { GroupFaces } from './group-faces.js';
import { GroupsService } from './groups.service.js';

/** Faces on photos: finding and grouping them in the worker, and what people see of them. Needs JobsModule.forRoot. */
@Module({
  imports: [StorageModule],
  controllers: [FacesController],
  providers: [
    // Loads the models on first use, which only the worker's jobs make.
    { provide: FACE_ENGINE, useFactory: () => new OnnxFaceEngine() },
    FindFaces,
    CropFace,
    GroupFaces,
    FacesSafetyNet,
    FaceJobs,
    GroupsService,
    FacesService,
  ],
})
export class FacesModule {}
