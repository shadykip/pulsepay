module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [2, 'always', ['api', 'dispatcher', 'infra', 'ci', 'docs', 'dashboard']],
  },
};
