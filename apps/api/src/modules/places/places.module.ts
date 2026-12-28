import { Module } from '@nestjs/common';
import { NamePlaces } from './name-places.js';
import { PlaceJobs } from './place-jobs.js';
import { PlacesSafetyNet } from './places-safety-net.js';

/** Where photos were taken: the names of places, found in the worker. Needs JobsModule.forRoot. */
@Module({ providers: [NamePlaces, PlacesSafetyNet, PlaceJobs] })
export class PlacesModule {}
