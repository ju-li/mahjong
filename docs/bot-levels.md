# Bot levels

Every bot has a level from 1 (easiest) to 20 (hardest). All levels play the same strategy. The level only sets how often a bot plays its best move, its 2nd-best move, or a random one.

| Level | Best move | 2nd-best move | Random move | Hands won (measured) |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 0% | 50% | 50% | 0.2% |
| 2 | 5% | 55% | 40% |  |
| 3 | 10% | 60% | 30% | 1.2% |
| 4 | 15% | 65% | 20% |  |
| 5 | 20% | 65% | 15% | 3.8% |
| 6 | 25% | 65% | 10% |  |
| 7 | 30% | 62% | 8% | 5.9% |
| 8 | 35% | 59% | 6% |  |
| 9 | 40% | 55% | 5% | 9.2% |
| 10 | 45% | 51% | 4% |  |
| 11 | 50% | 47% | 3% | 11.4% |
| 12 | 55% | 43% | 2% |  |
| 13 | 60% | 39% | 1% | 13.6% |
| 14 | 65% | 35% | 0% |  |
| 15 | 70% | 30% | 0% | 14.0% |
| 16 | 75% | 25% | 0% |  |
| 17 | 80% | 20% | 0% | 17.8% |
| 18 | 85% | 15% | 0% |  |
| 19 | 92% | 8% | 0% | 20.8% |
| 20 | 100% | 0% | 0% | 23.2% |

The first four columns are `LEVEL_ODDS` in `packages/bots/src/levels.ts`. A test keeps the two the same, so change both together.

## What the moves are

The bot rolls once for each decision. Each roll uses a new random number, unrelated to the shuffle or to any other bot's roll.

| Move | Throwing a tile | Offered a chow, pung or kong |
| --- | --- | --- |
| Best | The tile its strategy ranks first | Takes it if it helps the hand, else passes |
| 2nd best | The tile ranked second | Always passes, so a useful claim is missed |
| Random | Any legal move | Any legal answer, passing included |

At every level a bot takes a win it is offered.

## Why the steps are uneven

Random moves cost a bot far more than 2nd-best ones, so they fade out first: quickly up to level 6, then slowly until they are gone at level 14. This makes each level add about the same strength, a little over one point of win rate.

"Hands won" is how often each of three bots at that level won a hand against one bot playing the old Medium: 320 hands per level, half MCR and half Hong Kong. Four equal players win about 20–25% each, because some hands are drawn. The figures can be off by one or two points, and blank levels were not measured. People play differently from bots, so use them to compare levels, not to predict a person's results.

## Old difficulties

Saved settings, open tables and past matches that name an old difficulty use the level that won about as often in the same test.

| Old difficulty | Level | Hands won (measured) |
| --- | ---: | ---: |
| Beginner | 4 | 2.5% |
| Easy | 9 | 8.6% |
| Medium | 19 | 21.2% |
| Hard | 20 | 22.0% |

Level 20 plays the old Hard strategy, so the gap between their figures is chance.

New players start at level 9. Onboarding offers levels 4, 9, 15 and 20.

## Automatic adjustment

After a solo match of 16 hands, one bot moves one level:

- You gained points over the match: the lowest-level bot goes up one.
- You lost points: the highest-level bot goes down one.
- You broke even, or that bot is already at level 20 or 1: nothing changes.

If several bots share that level, the first of them moves. Points carried over from an earlier match don't count. The change is made when the player starts the next match, unless they untick the box on the final score.
