import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/index.js';
import { CropFace } from './crop-face.js';
import { FACE_ENGINE, OnnxFaceEngine } from './engine/face-engine.js';
import { FaceJobs } from './face-jobs.js';
import { FacesSafetyNet } from './faces-safety-net.js';
import { FindFaces } from './find-faces.js';
import { GroupFaces } from './group-faces.js';

/** Faces on photos: finding and grouping them, in the worker. Needs JobsModule.forRoot. */
@Module({
  imports: [StorageModule],
  providers: [
    // Loads the models on first use, which only the worker's jobs make.
    { provide: FACE_ENGINE, useFactory: () => new OnnxFaceEngine() },
    FindFaces,
    CropFace,
    GroupFaces,
    FacesSafetyNet,
    FaceJobs,
  ],
})
export class FacesModule {}
