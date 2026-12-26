import { Module } from '@nestjs/common';
import { PeopleController } from './people.controller.js';
import { PeopleService } from './people.service.js';

/** The family's people and their cards: names, dates, contacts, a note. */
@Module({ controllers: [PeopleController], providers: [PeopleService] })
export class PeopleModule {}
