import { Module } from '@nestjs/common';
import { MapController } from './map.controller.js';
import { MapService } from './map.service.js';
import { NamePlaces } from './name-places.js';
import { PhotoPlaceController } from './photo-place.controller.js';
import { PhotoPlaceService } from './photo-place.service.js';
import { PlaceJobs } from './place-jobs.js';
import { PlacesSafetyNet } from './places-safety-net.js';

/**
 * Where photos were taken: their map, the places given by hand, and the names of places, found in
 * the worker. Needs
 * JobsModule.forRoot.
 */
@Module({
  controllers: [MapController, PhotoPlaceController],
  providers: [MapService, PhotoPlaceService, NamePlaces, PlacesSafetyNet, PlaceJobs],
})
export class PlacesModule {}
