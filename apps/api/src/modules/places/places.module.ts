import { Module } from '@nestjs/common';
import { MapController } from './map.controller.js';
import { MapService } from './map.service.js';
import { NamePlaces } from './name-places.js';
import { PlaceJobs } from './place-jobs.js';
import { PlacesSafetyNet } from './places-safety-net.js';

/**
 * Where photos were taken: their map, and the names of places, found in the worker. Needs
 * JobsModule.forRoot.
 */
@Module({
  controllers: [MapController],
  providers: [MapService, NamePlaces, PlacesSafetyNet, PlaceJobs],
})
export class PlacesModule {}
