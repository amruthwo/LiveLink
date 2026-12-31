// HIIT routines and the interval timer that runs them. The full routine follows
// the structure of the user's favourite Fitness Blender video: a 12-move
// warm-up, then 38 different moves at 20 seconds on, 10 seconds rest, in three
// blocks with water breaks between them.
(function (global) {
  'use strict';

  // art: the closest drawing in the Workout Guide library (CC BY-SA 4.0), if any.
  // frames: key poses for body.js's stick figure, used where no drawing fits,
  // played at `pace` seconds each. Muscles use the muscle map's names. `low`
  // marks moves with no jumping.
  const EXERCISES = {
    jog: { art: 'high-knees', name: 'Jog in place', cue: 'Light on your feet, arms moving.', frames: ['kneeL', 'stand', 'kneeR', 'stand'], pace: 0.3, primary: ['calves'], secondary: ['quads', 'hamstrings'], low: true },
    march: { art: 'high-knees', name: 'High knee march', cue: 'Pull each knee as high as you can.', frames: ['kneeL', 'stand', 'kneeR', 'stand'], pace: 0.6, primary: ['quads', 'abs'], secondary: ['adductors'], low: true },
    kickerRow: { art: 'standing-quad-stretch', name: 'Butt kicker row', cue: 'Pull your arms back as each heel kicks up.', frames: ['kickL', 'stand', 'kickR', 'stand'], pace: 0.6, primary: ['hamstrings', 'lats'], secondary: ['shoulders', 'traps'], low: true },
    frontKicks: { name: 'Front kicks', cue: 'Alternate legs, arms in for balance.', frames: ['frontKickL', 'side', 'frontKickR', 'side'], pace: 0.55, primary: ['quads', 'abs'], secondary: ['adductors'], low: true },
    stretchTouch: { art: 'toe-touch', name: 'Overhead stretch + toe touch', cue: 'Reach high, then fold with a flat back.', frames: ['armsUp', 'toeTouch'], pace: 1.2, primary: ['hamstrings', 'lowerback'], secondary: ['shoulders', 'lats'], low: true },
    walkDown: { art: 'inchworm', name: 'Walk down', cue: 'Walk your hands out to a plank and back.', frames: ['toeTouch', 'pike', 'plank', 'pike', 'toeTouch'], pace: 1, primary: ['shoulders', 'abs'], secondary: ['hamstrings', 'triceps'], low: true },
    reverseLunge: { art: 'reverse-lunge', name: 'Reverse lunges', cue: 'Step back and drop straight down between your feet.', frames: ['side', 'lunge', 'side', 'lungeSwap'], pace: 0.9, primary: ['quads', 'glutes'], secondary: ['hamstrings'], low: true },
    sideLunge: { art: 'lateral-lunge', name: 'Side lunges', cue: 'Keep the far leg straight.', frames: ['stand', 'sideLungeL', 'stand', 'sideLungeR'], pace: 0.9, primary: ['quads', 'adductors'], secondary: ['glutes'], low: true },
    buttKicks: { art: 'standing-quad-stretch', name: 'Butt kickers', cue: 'Quick feet, heels to glutes.', frames: ['kickL', 'kickR'], pace: 0.25, primary: ['hamstrings'], secondary: ['calves', 'quads'] },
    squat: { art: 'bodyweight-squat', name: 'Squats', cue: 'Weight in your heels, chest up, back flat.', frames: ['stand', 'squat'], pace: 0.9, primary: ['quads', 'glutes'], secondary: ['hamstrings', 'abs'], low: true },
    curtsy: { art: 'curtsy-lunge', name: 'Curtsy lunges', cue: 'Step back and behind, up through the center.', frames: ['stand', 'curtsyL', 'stand', 'curtsyR'], pace: 0.9, primary: ['glutes', 'quads'], secondary: ['adductors'], low: true },
    jacks: { art: 'jumping-jack', name: 'Jumping jacks', cue: 'Full range of motion, then pick up the pace.', frames: ['stand', 'jackOpen'], pace: 0.35, primary: ['calves', 'shoulders'], secondary: ['adductors', 'glutes'] },
    stepJacks: { art: 'jumping-jack', name: 'Step jacks', cue: 'Step out one side at a time, arms overhead.', frames: ['stand', 'jackOpen'], pace: 0.6, primary: ['shoulders', 'calves'], secondary: ['adductors'], low: true },

    highKnees: { art: 'high-knees', name: 'High knees', cue: 'Knees high, land soft, move fast.', frames: ['kneeL', 'kneeR'], pace: 0.22, primary: ['quads', 'abs'], secondary: ['calves'] },
    climbers: { art: 'mountain-climber', name: 'Mountain climbers', cue: 'Drive the knees in, core tight.', frames: ['climbL', 'climbR'], pace: 0.25, primary: ['abs', 'shoulders'], secondary: ['quads', 'chest'], low: true },
    skiSumo: { art: 'jump-squat', name: 'Ski to sumo squat', cue: 'Narrow to wide and back, land softly.', frames: ['squat', 'stand+up', 'sumo', 'stand+up'], pace: 0.5, primary: ['quads', 'glutes'], secondary: ['adductors', 'calves'] },
    lateralJumps: { art: 'skater-hop', name: 'Lateral jumps', cue: 'Jump as far as you can to each side.', frames: ['sideLungeL', 'stand+up', 'sideLungeR', 'stand+up'], pace: 0.45, primary: ['quads', 'glutes'], secondary: ['calves', 'adductors'] },
    burpees: { art: 'burpee', name: 'Burpees', cue: 'Down, kick back, jump up hard.', frames: ['stand', 'squatLow', 'plank', 'squatLow', 'armsUp+up'], pace: 0.45, primary: ['quads', 'chest', 'shoulders'], secondary: ['abs', 'triceps', 'glutes'] },
    splitJumps: { art: 'split-squat', name: 'Split jumps', cue: 'Switch legs in the air.', frames: ['lunge', 'side+up', 'lungeSwap', 'side+up'], pace: 0.45, primary: ['quads', 'glutes'], secondary: ['hamstrings', 'calves'] },
    sideStepJumps: { art: 'lateral-shuffle', name: 'Side step jumps', cue: 'Squat, step to the side, explode up.', frames: ['squat', 'sideLungeR', 'armsUp+up', 'squat', 'sideLungeL', 'armsUp+up'], pace: 0.5, primary: ['quads', 'glutes'], secondary: ['calves'] },
    spiderPushups: { art: 'push-up', name: 'Spider-man push-ups', cue: 'Knee toward elbow as you lower.', frames: ['plank', 'climbL', 'plankDown', 'plank', 'climbR', 'plankDown'], pace: 0.6, primary: ['chest', 'obliques'], secondary: ['triceps', 'shoulders'], low: true },
    jackknife: { art: 'v-up', name: 'Single-leg jackknife', cue: 'Reach for one raised foot, then switch.', frames: ['lieBack', 'vUp'], pace: 0.7, primary: ['abs'], secondary: ['adductors', 'quads'], low: true },
    broadJump: { art: 'jump-squat', name: 'Broad jumps', cue: 'Wind up and jump as far as you can.', frames: ['side', 'squat', 'side+up', 'side'], pace: 0.5, primary: ['quads', 'glutes'], secondary: ['hamstrings', 'calves'] },
    jumpLunge: { art: 'split-squat', name: 'Jumping lunges', cue: 'Drop down, pop up, switch.', frames: ['lunge', 'side+up', 'lungeSwap', 'side+up'], pace: 0.5, primary: ['quads', 'glutes'], secondary: ['hamstrings', 'calves'] },
    applause: { art: 'jump-squat', name: 'Round of applause', cue: 'Clap your feet in the air, then your hands.', frames: ['squat', 'jackOpen+up', 'stand', 'armsUp+up'], pace: 0.45, primary: ['quads', 'calves'], secondary: ['adductors', 'shoulders'] },
    fastFeet: { art: 'fast-feet', name: 'Fast feet', cue: 'Sit into a squat and move your feet fast.', frames: ['squat', 'sumo'], pace: 0.15, primary: ['quads', 'calves'], secondary: ['glutes'] },
    upOutJacks: { art: 'jumping-jack', name: 'Up and out jacks', cue: 'Out, then in front.', frames: ['jackOpen', 'flyOpen'], pace: 0.35, primary: ['shoulders', 'calves'], secondary: ['adductors'] },
    starJumps: { art: 'jumping-jack', name: 'Star jumps', cue: 'Explode into a star.', frames: ['squat', 'jackOpen+up'], pace: 0.5, primary: ['quads', 'calves', 'shoulders'], secondary: ['glutes'] },
    kneesSwitch: { art: 'high-knees', name: 'Two knees + switch foot', cue: 'Two knee drives on one side, then switch.', frames: ['kneeL', 'stand', 'kneeL', 'stand', 'kneeR', 'stand', 'kneeR', 'stand'], pace: 0.35, primary: ['abs', 'quads'], secondary: ['calves'] },
    getUps: { art: 'v-up', name: 'Get-ups', cue: 'Crunch up and tap your toes.', frames: ['lieBack', 'sitReach'], pace: 0.8, primary: ['abs'], secondary: ['hamstrings', 'shoulders'], low: true },
    plankJacks: { art: 'plank-jack', name: 'Plank jacks', cue: 'Hop your feet apart and together, body straight.', frames: ['plank', 'plankWide'], pace: 0.35, primary: ['abs', 'shoulders'], secondary: ['adductors', 'calves'] },
    powerSkips: { art: 'high-knees', name: 'Power skips', cue: 'Drive up as high as you can each side.', frames: ['kneeL+up', 'stand', 'kneeR+up', 'stand'], pace: 0.4, primary: ['calves', 'quads'], secondary: ['glutes', 'abs'] },
    sideLungeJump: { art: 'lateral-lunge', name: 'Side lunge + center jump', cue: 'Lunge to the side, jump up in the center.', frames: ['sideLungeL', 'armsUp+up', 'sideLungeR', 'armsUp+up'], pace: 0.6, primary: ['quads', 'glutes'], secondary: ['adductors', 'calves'] },
    squatBurpee: { art: 'squat-thrust', name: 'Squat hold burpee', cue: 'Drop, hold low, kick out and back.', frames: ['squatLow', 'plank', 'squatLow', 'squat'], pace: 0.55, primary: ['quads', 'chest'], secondary: ['abs', 'shoulders', 'glutes'], low: true },
    pushups: { art: 'push-up', name: 'Push-ups', cue: 'Full or from your knees. Core tight.', frames: ['plank', 'plankDown'], pace: 0.8, primary: ['chest', 'triceps'], secondary: ['shoulders', 'abs'], low: true },
    russianTwist: { art: 'russian-twist', name: 'Russian twist', cue: 'Full rotation beats speed. Feet up to make it harder.', frames: ['twistL', 'twistR'], pace: 0.7, primary: ['obliques', 'abs'], secondary: ['lowerback'], low: true },
    ozSquats: { art: 'jump-squat', name: 'Oz squats', cue: 'Squat, explode up and click your heels.', frames: ['squat', 'armsUp+up'], pace: 0.55, primary: ['quads', 'glutes'], secondary: ['calves'] },
    powerCurtsy: { art: 'curtsy-lunge', name: 'Power curtsy', cue: 'Curtsy back, come up and jump in the center.', frames: ['curtsyL', 'armsUp+up', 'curtsyR', 'armsUp+up'], pace: 0.55, primary: ['glutes', 'quads'], secondary: ['adductors', 'calves'] },
    highKickJump: { name: 'Two high kicks + jump', cue: 'Kick twice on one leg, then jump high.', frames: ['frontKickL', 'side', 'frontKickL', 'side+up', 'frontKickR', 'side', 'frontKickR', 'side+up'], pace: 0.4, primary: ['quads', 'abs'], secondary: ['calves', 'hamstrings'] },
    rocketSquat: { art: 'jump-squat', name: 'Rocket squat', cue: 'Sink in three steps, then blast off.', frames: ['stand', 'squat', 'squatLow', 'armsUp+up'], pace: 0.55, primary: ['quads', 'glutes'], secondary: ['calves'] },
    pikeTap: { art: 'mountain-climber', name: 'Plank pike + knee tuck', cue: 'Hips up, then bring a knee in toward your hands.', frames: ['plank', 'pike', 'plank', 'climbL', 'plank', 'pike', 'plank', 'climbR'], pace: 0.5, primary: ['abs', 'shoulders'], secondary: ['triceps', 'hamstrings'], low: true },
    kickerDrops: { art: 'standing-quad-stretch', name: 'Butt kicker drops', cue: 'Three kicks, then drop and touch the ground.', frames: ['kickL', 'kickR', 'kickL', 'squatLow'], pace: 0.35, primary: ['hamstrings', 'quads'], secondary: ['glutes', 'calves'] },
    pulseLunges: { art: 'forward-lunge', name: 'Three pulse lunges', cue: 'Pulse three times, then switch legs.', frames: ['lunge', 'side', 'lunge', 'side', 'lunge', 'side', 'lungeSwap', 'side', 'lungeSwap', 'side', 'lungeSwap', 'side'], pace: 0.3, primary: ['quads', 'glutes'], secondary: ['hamstrings'], low: true },
    dipKicks: { art: 'crab-walk', name: 'Tricep dip kicks', cue: 'Press up as you kick one foot out.', frames: ['dipDown', 'dipUp'], pace: 0.6, primary: ['triceps'], secondary: ['shoulders', 'abs', 'quads'], low: true },
    upDownPlank: { art: 'plank', name: 'Up-down plank', cue: 'Down, down, up, up. Lead with a different arm each time.', frames: ['plank', 'forearmPlank', 'plank'], pace: 0.6, primary: ['triceps', 'abs'], secondary: ['shoulders', 'chest'], low: true },
    kickSquat: { art: 'bodyweight-squat', name: 'Front kick + squat', cue: 'Kick in front, then one smooth squat.', frames: ['frontKickL', 'side', 'squat', 'stand', 'frontKickR', 'side', 'squat', 'stand'], pace: 0.5, primary: ['quads', 'glutes'], secondary: ['abs', 'hamstrings'], low: true },
    stutterJacks: { art: 'jumping-jack', name: 'Stutter jacks', cue: 'Break each jack into three steps.', frames: ['stand', 'flyOpen', 'jackOpen', 'flyOpen'], pace: 0.3, primary: ['shoulders', 'calves'], secondary: ['adductors'] },
    splitJumpSquat: { art: 'jump-squat', name: 'Split jump squat', cue: 'Apart, apart and down. Switch the lead leg.', frames: ['stand', 'jackOpen+up', 'sumo', 'stand+up'], pace: 0.45, primary: ['quads', 'glutes'], secondary: ['adductors', 'calves'] },
    flyJacks: { art: 'jumping-jack', name: 'Fly jacks', cue: 'Light on your feet, arms flying out.', frames: ['stand', 'flyOpen'], pace: 0.3, primary: ['shoulders', 'calves'], secondary: ['chest', 'adductors'] },
    plyoSideLunge: { art: 'lateral-lunge', name: 'Plyo toe-tap side lunge', cue: 'Stay low, tap the foot, come to center.', frames: ['sideLungeL', 'squat+up', 'sideLungeR', 'squat+up'], pace: 0.45, primary: ['quads', 'adductors'], secondary: ['glutes', 'calves'] },
    armCircles: { art: 'arm-circles', name: 'Arm circles', cue: 'Big circles forward, then back. Loosen the shoulders.', frames: ['armsUp', 'flyOpen'], pace: 0.6, primary: ['shoulders'], secondary: ['traps', 'chest'], low: true },
    reverseSnowAngel: { art: 'reverse-snow-angel', name: 'Reverse snow angels', cue: 'Face down, arms sweep from hips to overhead. Squeeze the shoulder blades.', frames: ['lieBack'], pace: 1, primary: ['traps', 'lats'], secondary: ['shoulders', 'lowerback'], low: true },
    gluteBridge: { art: 'glute-bridge', name: 'Glute bridges', cue: 'Drive through your heels, squeeze at the top.', frames: ['lieBack'], pace: 1, primary: ['glutes', 'hamstrings'], secondary: ['lowerback', 'abs'], low: true },
    singleGluteBridge: { art: 'single-leg-glute-bridge', name: 'Single-leg glute bridges', cue: 'One leg up, hips level. Switch halfway.', frames: ['lieBack'], pace: 1.2, primary: ['glutes', 'hamstrings'], secondary: ['lowerback', 'abs'], low: true },
    pikePushup: { art: 'pike-push-up', name: 'Pike push-ups', cue: 'Hips high, lower the top of your head toward the floor.', frames: ['pike'], pace: 1, primary: ['shoulders', 'triceps'], secondary: ['chest', 'abs'], low: true },
    superman: { art: 'superman', name: 'Supermans', cue: 'Lift arms and legs together, hold a beat, lower slowly.', frames: ['lieBack'], pace: 1, primary: ['lowerback', 'glutes'], secondary: ['traps', 'hamstrings'], low: true },
    singleLegRdl: { art: 'single-leg-romanian-deadlift', name: 'Single-leg Romanian deadlifts', cue: 'Hinge at the hips, back flat, reach for the floor. Switch halfway. A weight is optional.', frames: ['side', 'toeTouch'], pace: 1.2, primary: ['hamstrings', 'glutes'], secondary: ['lowerback', 'calves'], low: true },
    proneY: { art: 'prone-y-raise', name: 'Prone Y raises', cue: 'Face down, thumbs up, lift your arms in a Y.', frames: ['lieBack'], pace: 1, primary: ['traps', 'shoulders'], secondary: ['lats', 'lowerback'], low: true },
    doorwayRow: { art: 'doorway-row', name: 'Doorway rows', cue: 'Hold a sturdy door frame, lean back, pull your chest to it.', frames: ['side'], pace: 1, primary: ['lats', 'biceps'], secondary: ['traps', 'forearms'], low: true },
    splitSquat: { art: 'split-squat', name: 'Split squats', cue: 'Long stance, drop the back knee straight down. Switch halfway.', frames: ['lunge', 'side'], pace: 1.1, primary: ['quads', 'glutes'], secondary: ['hamstrings', 'adductors'], low: true },
    sidePlank: { art: 'side-plank', name: 'Side plank', cue: 'Hips high, body straight. Switch sides halfway.', frames: ['plank'], pace: 1, primary: ['obliques', 'abs'], secondary: ['shoulders', 'glutes'], low: true },
    deadBug: { art: 'dead-bug', name: 'Dead bugs', cue: 'Lower back pressed down, opposite arm and leg reach out slowly.', frames: ['lieBack'], pace: 1.2, primary: ['abs'], secondary: ['obliques', 'adductors'], low: true },

    quadStretch: { art: 'standing-quad-stretch', name: 'Quad stretch', cue: 'Heel to glute, knees together. 20 seconds each leg.', frames: ['kickL'], pace: 2, primary: ['quads'], secondary: ['adductors'], low: true },
    hamstringStretch: { art: 'hamstring-stretch', name: 'Hamstring stretch', cue: 'Heel on a chair or step, lean forward from the hips. 20 seconds each leg.', frames: ['toeTouch'], pace: 2, primary: ['hamstrings'], secondary: ['calves', 'lowerback'], low: true },
    calfStretch: { art: 'wall-calf-stretch', name: 'Calf stretch', cue: 'Hands on the wall, back heel down. 20 seconds each leg.', frames: ['lunge'], pace: 2, primary: ['calves'], secondary: ['hamstrings'], low: true },
    chestStretch: { art: 'doorway-chest-stretch', name: 'Doorway chest stretch', cue: 'Forearms on the door frame, step through gently.', frames: ['side'], pace: 2, primary: ['chest'], secondary: ['shoulders', 'biceps'], low: true },
    shoulderStretch: { art: 'cross-body-shoulder-stretch', name: 'Cross-body shoulder stretch', cue: 'Pull one arm across your chest. 20 seconds each arm.', frames: ['stand'], pace: 2, primary: ['shoulders'], secondary: ['traps', 'triceps'], low: true },
    worldsGreatest: { art: 'worlds-greatest-stretch', name: 'World\u2019s greatest stretch', cue: 'Lunge, elbow to instep, then rotate and reach up. Switch halfway.', frames: ['lunge'], pace: 2, primary: ['adductors', 'hamstrings'], secondary: ['obliques', 'shoulders', 'quads'], low: true },
    hipFlexor: { art: 'kneeling-hip-flexor-stretch', name: 'Kneeling hip flexor stretch', cue: 'Back knee down, tuck your pelvis, lean forward. 20 seconds each side.', frames: ['lunge'], pace: 2, primary: ['quads', 'adductors'], secondary: ['abs'], low: true },
    butterfly: { art: 'butterfly-stretch', name: 'Butterfly stretch', cue: 'Soles together, knees drop toward the floor.', frames: ['twistL'], pace: 2, primary: ['adductors'], secondary: ['glutes'], low: true },
    forwardFold: { art: 'seated-forward-fold-stretch', name: 'Seated forward fold', cue: 'Legs long, fold from the hips, breathe out.', frames: ['sitReach'], pace: 2, primary: ['hamstrings', 'lowerback'], secondary: ['calves'], low: true },
    torsoTwist: { art: 'torso-twist-stretch', name: 'Seated twist', cue: 'Sit tall, rotate gently. 20 seconds each way.', frames: ['twistL', 'twistR'], pace: 2, primary: ['obliques'], secondary: ['lowerback', 'glutes'], low: true },
    catCow: { art: 'cat-cow-stretch', name: 'Cat-cow', cue: 'On all fours, round then arch your spine with your breath.', frames: ['plank'], pace: 2, primary: ['lowerback', 'abs'], secondary: ['traps'], low: true },
    childsPose: { art: 'childs-pose', name: 'Child\u2019s pose', cue: 'Sit back on your heels, arms long, breathe slowly.', frames: ['lieBack'], pace: 2, primary: ['lats', 'lowerback'], secondary: ['shoulders', 'glutes'], low: true },
    jumpSquats: { art: 'jump-squat', name: 'Jump squats', cue: 'Finish those legs. Go as hard as you can.', frames: ['squat', 'armsUp+up'], pace: 0.5, primary: ['quads', 'glutes'], secondary: ['calves', 'hamstrings'] },
  };

  const WARMUP = ['jog', 'march', 'kickerRow', 'armCircles', 'stretchTouch', 'walkDown', 'reverseLunge', 'sideLunge', 'buttKicks', 'squat', 'curtsy', 'jacks'];
  // The video's blocks, with six leg-heavy jumps swapped for strength moves
  // that cover what cycling, rowing and the rest of HIIT miss: upper back,
  // hamstrings and glutes under load, pushing, and lower back.
  const BLOCK_1 = ['highKnees', 'climbers', 'skiSumo', 'lateralJumps', 'burpees', 'splitJumps', 'reverseSnowAngel', 'spiderPushups', 'jackknife', 'gluteBridge', 'jumpLunge', 'pikePushup', 'fastFeet', 'upOutJacks', 'starJumps', 'kneesSwitch'];
  const BLOCK_2 = ['getUps', 'plankJacks', 'powerSkips', 'sideLungeJump', 'squatBurpee', 'pushups', 'russianTwist', 'ozSquats', 'powerCurtsy', 'superman'];
  const BLOCK_3 = ['rocketSquat', 'pikeTap', 'kickerDrops', 'pulseLunges', 'dipKicks', 'upDownPlank', 'kickSquat', 'proneY', 'singleLegRdl', 'flyJacks', 'plyoSideLunge', 'jumpSquats'];

  // Strength: slower and longer than HIIT, aimed at the same gaps.
  const STRENGTH_ROUND = ['splitSquat', 'doorwayRow', 'pushups', 'singleLegRdl', 'pikePushup', 'singleGluteBridge', 'reverseSnowAngel', 'sidePlank', 'deadBug'];
  const STRETCHES = ['quadStretch', 'hamstringStretch', 'calfStretch', 'chestStretch', 'shoulderStretch', 'worldsGreatest', 'hipFlexor', 'butterfly', 'forwardFold', 'torsoTwist', 'catCow', 'childsPose'];

  const ROUTINES = [
    {
      id: 'full',
      code: 1,
      name: 'Full HIIT',
      blurb: 'A different move every interval. 12-move warm-up, then 38 moves in three blocks.',
      warmup: WARMUP,
      warmupSeconds: 25,
      blocks: [BLOCK_1, BLOCK_2, BLOCK_3],
      work: 20,
      rest: 10,
      breakSeconds: 30,
    },
    {
      id: 'express',
      code: 2,
      name: 'Express',
      blurb: 'Short on time: a 6-move warm-up and 18 favourites in two blocks.',
      warmup: ['jog', 'march', 'stretchTouch', 'reverseLunge', 'squat', 'jacks'],
      warmupSeconds: 25,
      blocks: [
        ['highKnees', 'climbers', 'skiSumo', 'burpees', 'jumpLunge', 'pushups', 'russianTwist', 'starJumps', 'plankJacks'],
        ['rocketSquat', 'getUps', 'lateralJumps', 'dipKicks', 'upDownPlank', 'powerSkips', 'fastFeet', 'pikeTap', 'jumpSquats'],
      ],
      work: 20,
      rest: 10,
      breakSeconds: 30,
    },
    {
      id: 'low',
      code: 3,
      name: 'Low impact',
      blurb: 'No jumping, easy on the joints and the downstairs neighbours. 30 seconds on, 15 off.',
      warmup: ['march', 'kickerRow', 'armCircles', 'stretchTouch', 'walkDown', 'squat'],
      warmupSeconds: 25,
      blocks: [
        ['stepJacks', 'reverseLunge', 'climbers', 'squat', 'pushups', 'russianTwist', 'curtsy', 'getUps'],
        ['sideLunge', 'pikeTap', 'dipKicks', 'kickSquat', 'upDownPlank', 'pulseLunges', 'squatBurpee', 'spiderPushups'],
      ],
      work: 30,
      rest: 15,
      breakSeconds: 30,
    },
    {
      id: 'strength',
      code: 4,
      name: 'Strength',
      kind: 'strength',
      blurb: 'Bodyweight strength for the muscles cardio misses: upper back, hamstrings, glutes and shoulders. Two rounds, 40 seconds on, 20 off. Two or three times a week.',
      warmup: ['armCircles', 'march', 'squat', 'catCow'],
      warmupSeconds: 30,
      blocks: [STRENGTH_ROUND, STRENGTH_ROUND],
      blockLabel: 'Round',
      work: 40,
      rest: 20,
      breakSeconds: 60,
    },
    {
      id: 'stretch',
      code: 5,
      name: 'Stretch',
      kind: 'stretch',
      blurb: 'An easy cool-down after a ride, row or HIIT. Twelve 40-second holds; breathe and relax into each one.',
      warmup: [],
      warmupSeconds: 0,
      blocks: [STRETCHES],
      blockLabel: 'Stretches',
      work: 40,
      rest: 5,
      restName: 'Next',
      breakSeconds: 0,
    },
  ];

  const GET_READY = 10;

  // The name a phase shows on the watch, also hashed to match watch steps.
  function stepName(phase) {
    if (phase.kind === 'rest') return phase.restName || 'Rest';
    if (phase.kind === 'break') return phase.label;
    if (phase.kind === 'ready') return 'Get ready';
    return EXERCISES[phase.ex].name;
  }

  // Same arithmetic as nameHash() in the watch's LiveLinkField.mc.
  function nameHash(text) {
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) % 1000003;
    return hash;
  }

  // Finds the phase the watch is on: by its notes tag when present, otherwise
  // the next phase after `from` whose name matches.
  function locate(routine, index, hash, from) {
    const list = phases(routine);
    if (index >= 0 && index < list.length) return index;
    if (hash < 0) return -1;
    for (let i = Math.max(1, from); i < list.length; i++) {
      if (nameHash(stepName(list[i])) === hash) return i;
    }
    return -1;
  }

  // The routine as a flat list of timed phases.
  function phases(routine) {
    const out = [{ kind: 'ready', seconds: GET_READY, ex: routine.warmup[0] || routine.blocks[0][0] }];
    routine.warmup.forEach((ex) => out.push({ kind: 'warmup', seconds: routine.warmupSeconds, ex }));
    if (routine.warmup.length) out.push({ kind: 'break', seconds: routine.breakSeconds, ex: routine.blocks[0][0], label: 'Warm-up done' });
    routine.blocks.forEach((block, b) => {
      block.forEach((ex, i) => {
        out.push({ kind: 'work', seconds: routine.work, ex, block: b });
        const last = i === block.length - 1;
        if (!last) out.push({ kind: 'rest', seconds: routine.rest, ex: block[i + 1], restName: routine.restName });
        else if (b < routine.blocks.length - 1) out.push({ kind: 'break', seconds: routine.breakSeconds, ex: routine.blocks[b + 1][0], label: routine.kind === 'strength' ? 'Round 2' : 'Water break' });
      });
    });
    return out;
  }

  function summary(routine) {
    const list = phases(routine);
    const seconds = list.reduce((a, p) => a + p.seconds, 0);
    const intervals = list.filter((p) => p.kind === 'work').length;
    const muscles = {};
    for (const p of list.filter((q) => q.kind === 'work')) {
      for (const m of EXERCISES[p.ex].primary) muscles[m] = (muscles[m] || 0) + 1;
    }
    const ranked = Object.entries(muscles).sort((a, b) => b[1] - a[1]).map(([m]) => m);
    return { seconds, intervals, primary: ranked.slice(0, 4), secondary: ranked.slice(4, 8) };
  }

  // A timer driven by wall-clock time, so a busy phone can't make it drift.
  // onTick gets the current phase and seconds left; onPhase fires on each change.
  class Player {
    constructor(routine, handlers) {
      this.routine = routine;
      this.list = phases(routine);
      this.handlers = handlers;
      this.index = 0;
      this.phaseStart = 0;
      this.pausedLeft = null;
      this.timer = null;
      this.startMs = 0;
      this.workSeconds = 0;
      this.completed = 0;
      this.lastWhole = null;
    }

    get total() {
      return this.list.filter((p) => p.kind === 'work').length;
    }

    get phase() {
      return this.list[this.index];
    }

    start(index) {
      this.startMs = Date.now();
      this.enter(index || 0);
      this.timer = setInterval(() => this.tick(), 100);
    }

    // The final step done counts too, when the watch ends the workout there.
    finishAtEnd() {
      if (this.phase.kind === 'work') {
        this.completed += 1;
        this.workSeconds += this.phase.seconds;
      }
      this.finish();
    }

    enter(index, seconds) {
      this.index = index;
      this.phaseStart = Date.now() - ((this.phase.seconds - (seconds != null ? seconds : this.phase.seconds)) * 1000);
      this.lastWhole = null;
      this.handlers.onPhase(this.phase, this.list[index + 1], this);
    }

    left() {
      if (this.pausedLeft != null) return this.pausedLeft;
      return Math.max(0, this.phase.seconds - (Date.now() - this.phaseStart) / 1000);
    }

    tick() {
      if (this.pausedLeft != null) return;
      const left = this.left();
      const whole = Math.ceil(left);
      if (whole !== this.lastWhole) {
        this.lastWhole = whole;
        this.handlers.onSecond(whole, this.phase, this);
      }
      this.handlers.onTick(left, this.phase, this);
      // When following the watch, its step change moves us on, not our clock.
      if (left <= 0 && !this.following) this.advance(true);
    }

    // Follows the watch's workout: jumps to its step and lines our countdown up
    // with the watch's timer. Counts any steps the watch completed in between.
    follow(index, elapsedSeconds) {
      this.following = true;
      if (index !== this.index) {
        for (let i = this.index; i < index; i++) {
          if (this.list[i].kind === 'work') {
            this.completed += 1;
            this.workSeconds += this.list[i].seconds;
          }
        }
        this.enter(index, Math.max(0, this.list[index].seconds - elapsedSeconds));
        return;
      }
      if (this.pausedLeft != null) return;
      const left = Math.max(0, this.phase.seconds - elapsedSeconds);
      if (Math.abs(left - this.left()) > 1) this.phaseStart = Date.now() - (this.phase.seconds - left) * 1000;
    }

    // Counts the work phases before `index` as done.
    creditBefore(index) {
      for (let i = 0; i < index; i++) {
        if (this.list[i].kind === 'work') {
          this.completed += 1;
          this.workSeconds += this.list[i].seconds;
        }
      }
    }

    // Pauses or resumes with the watch's timer, without toggling twice.
    setPaused(paused) {
      if ((this.pausedLeft != null) !== paused) this.togglePause();
    }

    advance(finished) {
      if (this.phase.kind === 'work' && finished) {
        this.completed += 1;
        this.workSeconds += this.phase.seconds;
      }
      if (this.index + 1 >= this.list.length) {
        this.finish();
        return;
      }
      this.enter(this.index + 1);
    }

    skip() {
      this.pausedLeft = null;
      this.advance(false);
    }

    back() {
      this.pausedLeft = null;
      let i = this.index - 1;
      while (i > 0 && this.list[i].kind === 'rest') i -= 1;
      this.enter(Math.max(0, i));
    }

    togglePause() {
      if (this.pausedLeft == null) {
        this.pausedLeft = this.left();
      } else {
        const left = this.pausedLeft;
        this.pausedLeft = null;
        this.phaseStart = Date.now() - (this.phase.seconds - left) * 1000;
      }
      return this.pausedLeft != null;
    }

    stop() {
      clearInterval(this.timer);
      this.timer = null;
    }

    finish() {
      this.stop();
      this.handlers.onFinish(this.result());
    }

    result() {
      return {
        routine: this.routine.id,
        routineName: this.routine.name,
        kind: this.routine.kind || 'hiit',
        startMs: this.startMs,
        endMs: Date.now(),
        completed: this.completed,
        total: this.total,
        workSeconds: this.workSeconds,
      };
    }
  }

  global.Hiit = { EXERCISES, ROUTINES, phases, summary, stepName, nameHash, locate, Player };
})(window);
