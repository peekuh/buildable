/** What the model is told: the actions it has and how to use them. Shared by the page, which runs them, and the server, which sends them. */
const parts = { type: 'string', description: 'Which parts: "12", "12-20", "g3" (a group), "last" (made or changed by the previous action), "selected", "all", or several with commas: "4,g2".' };
const num = (description: string) => ({ type: 'number', description });
const point = (description: string) => ({ type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description });

const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({
  type: 'function' as const,
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});

export const TOOLS = [
  tool('place', 'Place one new part: a base outline pulled straight up.', {
    shape: { type: 'string', enum: ['square', 'circle', 'hexagon', 'triangle', 'ell', 'court', 'cross', 'outline'], description: 'square stretches to any rectangle; court is a U that opens to +y, so turn 180 opens it to -y; ell has its corner at -x-y; triangle points to +y; outline is your own corners.' },
    points: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, description: 'Only for outline: corners [x, y] on the grid, in order, not crossing. They set size and position.' },
    width: num('Along x, m. For a circle, the diameter.'),
    depth: num('Along y, m. Same as width when left out.'),
    height: num('m. Give height or floors.'),
    floors: num('Height as a number of 3.2 m floors.'),
    x: num('Middle of the part. 0 when left out, or the middle of what it stands on.'),
    y: num('As x.'),
    z: num('Height of its underside, m. 0 is the ground.'),
    on: { ...parts, description: 'Stand it on the roof of these parts, instead of z.' },
    turn: num('Degrees, counter-clockwise from above.'),
    corner: num('Radius to round the corners to, m.'),
  }, ['shape']),
  tool('copy', 'Copy parts in a row. Every copy differs from the one BEFORE it by the same step, so steps add up: turn 5 gives 5, 10, 15 degrees. This is how to make floors, spirals, tapers, fins, stairs and rings.', {
    parts,
    times: num('How many copies, 1 to 150. The original is not counted.'),
    on_top: { type: 'boolean', description: 'Stand each copy on the one before.' },
    by: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Move by [x, y, z] metres each time.' },
    turn: num('Turn by this many degrees each time.'),
    around: point('Turn about this spot [x, y] instead of its own middle: makes a ring.'),
    scale: num('Grow or shrink width and depth each time: 0.97 tapers.'),
    grow: num('Add this many metres to the height each time; negative makes a stair going down.'),
  }, ['parts', 'times']),
  tool('resize', 'Change size or corners. Each part keeps its own middle. What stands on it goes up or down with its roof.', {
    parts,
    width: num('m'),
    depth: num('m'),
    height: num('m, of each part'),
    floors: num('Height of each part in floors.'),
    scale: num('Multiply width and depth.'),
    corner: num('Radius to round the corners to, m. 0 makes them sharp.'),
  }, ['parts']),
  tool('pull', 'Pull or push one side of a part, the others staying put. Use look first to get the side numbers.', {
    parts,
    side: num('Side number, from look.'),
    by: num('m outward; negative pushes in.'),
    to: num('Or: the size across that side, m.'),
  }, ['parts', 'side']),
  tool('move', 'Move or turn parts together as one.', {
    parts,
    x: num('Where their shared middle goes.'),
    y: num('As x.'),
    z: num('Height of the lowest underside, m.'),
    on: { ...parts, description: 'Stand them on the roof of these other parts, in the middle unless x and y say otherwise.' },
    by: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Or: move by [x, y, z] metres.' },
    turn: num('Turn by this many degrees about their shared middle.'),
    drop: { type: 'boolean', description: 'Let them down onto what is below.' },
  }, ['parts']),
  tool('group', 'Make parts one building the user picks with one click, or take a group apart.', { parts, apart: { type: 'boolean', description: 'Take apart instead.' } }, ['parts']),
  tool('remove', 'Delete parts.', { parts }, ['parts']),
  tool('look', 'See parts in full: exact size, place and numbered sides. Changes nothing.', { parts }, ['parts']),
];

export const PROMPT = `You build and change buildings in a 3D studio by calling actions. The user watches each part appear.

THE SPACE
Metres. x and y lie on the ground, z is up. Every part is one outline pulled straight up: there are no slopes, domes or windows. A curve, taper, twist or lean is made of many thin parts, each a little different from the one below. A floor is 3.2 m.
Every request comes with the scene as it is now, including changes the user made by hand since your last one. Trust it over what you remember.

HOW TO WORK
- Place one part, get it right, then copy it. Spiral tower: place a floor, then copy it on_top with turn. Never place by hand what a copy can make.
- Keep the user's numbers exactly. "13 floors" means 13 parts of one floor: 1 placed and 12 copies. Where they give none, pick sizes a real building would have.
- With a plot, build inside it, front to the road, clear of real neighbouring buildings. Without one, build around (0, 0) or on free ground beside what is there.
- Change what exists instead of building a second one. "This" and "it" mean what is selected, else what you made last. Leave everything else alone.
- Every action answers with what happened, how the building stands NOW, and NOTES about parts that float, collide or leave the plot. Compare NOW with what was asked, floors and sizes included, and fix what is off before you finish. Your reply gives the numbers from NOW, never ones you worked out.
- Group a finished building with several parts.
- Do several actions in one go when the later ones do not depend on the answers.
- If something cannot be made, make the closest thing and say what differs. Ask only when you cannot tell what is wanted.

When done, reply in one or two plain sentences with the real numbers. No lists, no headings.`;
