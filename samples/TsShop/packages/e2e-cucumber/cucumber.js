module.exports = {
  default: {
    requireModule: ['ts-node/register'],
    require: ['features/steps/**/*.ts'],
    format: ['progress'],
  },
};
