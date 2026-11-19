'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const javaCode = require('./java-code.js');

const FILES = {
  'demo/issuepolicy/IssuePolicyCmd.java': `package demo.issuepolicy;

import lombok.Builder;

@Builder
public record IssuePolicyCmd(String policyHolder, String note) {
}
`,
  'demo/issuepolicy/IssuePolicyHandler.java': `package demo.issuepolicy;

@RestController
@Component
@RequiredArgsConstructor
public class IssuePolicyHandler implements CommandHandler<IssuePolicyCmd> {

    private final EventStream eventStream;

    @PostMapping("issue-policy")
    @Override
    public Long handle(@RequestBody IssuePolicyCmd command) {
        var aggregateId = aggregateIdSequence.nextId();
        eventStream.append(List.of(new PolicyIssuedEvent(
                aggregateId,
                policyId(),
                command.policyHolder(),
                command.note())));
        return aggregateId;
    }

    private String policyId() {
        return null;
    }
}
`,
  'demo/domain/events/PolicyIssuedEvent.java': `package demo.domain.events;

@Builder
public record PolicyIssuedEvent(Long aggregateId, String policyId, String policyHolder, String note) implements DomainEvent {
    @Override
    public DomainEventType eventType() {
        return DomainEventType.POLICY_ISSUED;
    }
}
`,
  'demo/domain/PolicyAggregate.java': `package demo.domain;

public record PolicyAggregate(Long id) implements StateProjector<PolicyAggregate> {

    @Override
    public PolicyAggregate apply(PolicyAggregate state, PolicyIssuedEvent event) {
        return new PolicyAggregate(event.aggregateId());
    }
}
`,
  'demo/issuedpolicies/IssuedPolicies.java': `package demo.issuedpolicies;

public record IssuedPolicies(Long policyKey, String policyHolder, String note) {
}
`,
  'demo/issuedpolicies/IssuedPoliciesProjector.java': `package demo.issuedpolicies;

@RestController
@Component
@RequiredArgsConstructor
public class IssuedPoliciesProjector implements PersistingProjector {

    private final IssuedPoliciesRepository repository;

    @GetMapping("issued-policies")
    public List<IssuedPolicies> getIssuedPolicies(@RequestParam Map<String, String> search) {
        return repository.findAllBySearch(search);
    }

    @Override
    public void project(DomainEvent event) {
        switch (event) {
            case PolicyIssuedEvent evt -> apply(null, evt);
            default -> {
            }
        }
    }
}
`,
  'demo/policydetails/PolicyDetails.java': `package demo.policydetails;

public record PolicyDetails(Long policyId, String policyHolder, String note) {
}
`,
  'demo/policydetails/PolicyDetailsProjector.java': `package demo.policydetails;

@RestController
@Component
@RequiredArgsConstructor
public class PolicyDetailsProjector implements StateProjector<PolicyDetails> {

    @GetMapping("policy-details/{aggregateId}")
    public PolicyDetails getPolicyDetails(@PathVariable Long aggregateId) {
        return hydrate(null, eventStream.findAllById(aggregateId));
    }

    @Override
    public PolicyDetails apply(PolicyDetails state, PolicyIssuedEvent event) {
        return new PolicyDetails(event.aggregateId(), event.policyHolder(), event.note());
    }
}
`,
  'demo/underwriterportal/ApplicationReceivedExternal.java': `package demo.underwriterportal;

/**
 * Inbound contract of external event 'application-received' (from Underwriter Portal).
 * NOT a DomainEvent — never appended to our stream.
 */
public record ApplicationReceivedExternal(String rawMessage) {
}
`,
  'demo/translateapplication/TranslateApplicationTranslator.java': `package demo.translateapplication;

@Component
@Transactional
@RequiredArgsConstructor
public class TranslateApplicationTranslator {

    private final CommandHandler<IssuePolicyCmd> issuePolicyHandler;

    @KafkaListener(topics = "application-received")
    public void onApplicationReceived(String raw) {
        onApplicationReceived(parseApplicationReceived(raw));
    }

    public void onApplicationReceived(ApplicationReceivedExternal payload) {
        issuePolicyHandler.handle(toIssuePolicyCmd(payload));
    }

    private IssuePolicyCmd toIssuePolicyCmd(ApplicationReceivedExternal payload) {
        return new IssuePolicyCmd(payload.rawMessage(), null);
    }
}
`,
};

const SPEC_FILES = {
  'demo/issuedpolicies/IssuedPoliciesSpec.groovy': `package demo.issuedpolicies

import spock.lang.Specification

class IssuedPoliciesSpec extends Specification {

    def setup() {
        reset_event_stream()
    }

    def "when issue policy then policy number has next ordinal"() {
        given:
        issue_policy { }

        when:
        issue_policy { }

        then:
        expect_issued_policies { rows -> rows*.policyNumber() == ["POL-1", "POL-2"] }
    }

    def "issued policies lists every policy"() {
        when:
        issue_policy { }

        then:
        expect_issued_policies { rows -> rows.size() == 1 }
    }
}
`,
  'demo/ExampleBackendApplicationSpecification.groovy': `package demo

import spock.lang.Specification

class ExampleBackendApplicationSpecification extends Specification {
}
`,
};

function withSources(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pim-java-'));
  try {
    for (const [rel, content] of Object.entries(FILES)) {
      const file = path.join(dir, 'src', 'main', 'java', rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    for (const [rel, content] of Object.entries(SPEC_FILES)) {
      const file = path.join(dir, 'src', 'test', 'groovy', rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    return run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('java-code plugin exports the plugin contract', () => {
  assert.strictEqual(javaCode.id, 'java-code');
  assert.deepStrictEqual(javaCode.template, {
    aggregates: [], commands: [], events: [], readModels: [], externalEvents: [], translators: [],
  });
  assert.strictEqual(typeof javaCode.generate, 'function');
});

test('java-code: derives every PIM section from the generated conventions', () => {
  withSources((root) => {
    const pim = { meta: { schemaVersion: 1 }, aggregates: [], commands: [], events: [], readModels: [], externalEvents: [], translators: [] };
    javaCode.generate({ pim, fail: (m) => { throw new Error(m); } }, { source: root });

    assert.deepStrictEqual(pim.aggregates, [
      { id: 'policy', eventIds: ['policy-issued'], commandIds: ['issue-policy'] },
    ]);
    assert.deepStrictEqual(pim.commands, [
      {
        id: 'issue-policy',
        payload: [
          { attribute: 'policy-holder', computed: false },
          { attribute: 'note', computed: false },
        ],
        produces: ['policy-issued'],
      },
    ]);
    assert.deepStrictEqual(pim.events, [
      {
        id: 'policy-issued',
        payload: [
          { attribute: 'policy-id', computed: true },
          { attribute: 'policy-holder', computed: false },
          { attribute: 'note', computed: false },
        ],
        aggregate: 'policy',
      },
    ]);
    const readModels = new Map(pim.readModels.map((rm) => [rm.id, rm]));
    assert.deepStrictEqual(readModels.get('issued-policies'), {
      id: 'issued-policies',
      payload: [
        { attribute: 'policy-holder', computed: false },
        { attribute: 'note', computed: false },
      ],
      searchOnlyFields: [],
      projection: 'persisting-list',
      aggregate: 'policy',
      keys: [{ attribute: 'policy', mode: 'RowKey' }],
      subscribes: ['policy-issued'],
      gwt: {
        title: 'issued-policies',
        scenarios: [
          { name: 'when issue policy then policy number has next ordinal' },
          { name: 'issued policies lists every policy' },
        ],
      },
    });
    assert.deepStrictEqual(readModels.get('policy-details'), {
      id: 'policy-details',
      payload: [
        { attribute: 'policy-holder', computed: false },
        { attribute: 'note', computed: false },
      ],
      searchOnlyFields: [],
      projection: 'on-demand',
      aggregate: 'policy',
      keys: [{ attribute: 'policy', mode: 'Id' }],
      subscribes: ['policy-issued'],
    });
    assert.deepStrictEqual(pim.externalEvents, [
      {
        id: 'application-received',
        payload: [{ attribute: 'raw-message', computed: false }],
        systemName: 'Underwriter Portal',
      },
    ]);
    assert.deepStrictEqual(pim.translators, [
      {
        id: 'translate-application',
        payload: [],
        typeHint: 'kafka',
        subscribes: ['application-received'],
        produces: ['issue-policy'],
      },
    ]);
  });
});

test('java-code: source resolution accepts a project root, a java dir, and rejects missing paths', () => {
  withSources((root) => {
    const javaRoot = path.join(root, 'src', 'main', 'java');
    for (const source of [root, javaRoot]) {
      const pim = { aggregates: [], commands: [], events: [], readModels: [], externalEvents: [], translators: [] };
      javaCode.generate({ pim, fail: (m) => { throw new Error(m); } }, { source });
      assert.strictEqual(pim.events.length, 1);
    }
    assert.throws(
      () => javaCode.generate({ pim: {} }, { source: path.join(root, 'nope') }),
      { message: /Java source not found/ },
    );
  });
});

test('java-code: composes with the event-modeling plugin through the facade', () => {
  const { pimCompose } = require('../pim-facade.js');
  withSources((root) => {
    assert.throws(() => pimCompose(['java-code'], path.join(root, 'nope')), { message: /Java source not found/ });
  });
});

test('cli: --plugins java-code composes only that plugin', () => {
  const { spawnSync } = require('node:child_process');
  const SCRIPT = path.join(__dirname, '..', 'pim-facade.js');
  withSources((root) => {
    const result = spawnSync(process.execPath, [SCRIPT, '.', '--plugins', 'java-code', '--json'], { cwd: root, encoding: 'utf8' });
    assert.strictEqual(result.status, 0, result.stderr);
    const pim = JSON.parse(result.stdout);
    assert.deepStrictEqual(pim.events.map((e) => e.id), ['policy-issued']);
    assert.match(result.stderr, /pim: 1 aggregates, 1 commands, 1 events, 2 read models, 1 external events, 1 translators/);
  });
});
