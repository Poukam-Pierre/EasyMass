import { IsBoolean } from 'class-validator';

/** Body of every `PATCH …/:id/sleep` endpoint: true puts the record to
 * sleep, false wakes it up. Records are never deleted — they have history
 * (masses, orders, money) that must stay readable. */
export class SetSleepingDto {
  @IsBoolean()
  sleeping!: boolean;
}
