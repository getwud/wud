@security
Feature: Docker image label provenance and hook execution hardening

  # Runs against an isolated ephemeral WUD instance + local OCI registry (127.0.0.1:5099)
  # so every scenario is deterministic, offline from external registries, and leaves the
  # shared e2e fixtures untouched.

  Scenario: Image-baked wud.watch=true is stripped and container is not watched when watchbydefault=false
    Given the isolated security E2E sandbox is running
    When I query the security WUD containers API
    Then the security WUD container list should not include wud_sec_e2e_watchoff_baked
    And the shared WUD container list should not include wud_sec_e2e_watchoff_baked

  Scenario: Image-baked wud.* labels are stripped from /api/containers when watchbydefault=true while safe labels remain
    Given the isolated security E2E sandbox is running
    When I query the security WUD containers API
    Then the security WUD container wud_sec_e2e_watchon_baked should have an available update to 2.0.0
    And the security WUD container wud_sec_e2e_watchon_baked should preserve label com.example.safe with value keep-me
    And the security WUD container wud_sec_e2e_watchon_baked should have no wud.* labels

  Scenario Outline: Image versions from <source> ignore runtime overrides
    Given the isolated security E2E sandbox is running
    When I query the security WUD containers API
    Then the security WUD container <container> should have an available update to 2.0.0
    And the security WUD container <container> should have image version <installed> and result version <candidate>
    Examples:
      | source                    | container                      | installed | candidate |
      | env:APP_VERSION           | wud_sec_e2e_watchon_crosshook  | 4.8.1     | 4.8.2     |
      | label:com.example.version | wud_sec_e2e_watchon_wudtarget  | 7.3.0     | 7.4.0     |

  Scenario: SemVer aliases identify a digest update even when only stable is watched
    Given the isolated security E2E sandbox is running
    When I query the security WUD containers API
    Then the security WUD container wud_sec_e2e_watchon_stable should have an available update to stable
    And the security WUD container wud_sec_e2e_watchon_stable should have image version 1.0.0 and result version 2.0.0

  Scenario: Image-baked exec hooks are never executed on update and are not promoted on recreate
    Given the isolated security E2E sandbox is running
    When I trigger Docker update sec for security WUD container wud_sec_e2e_watchon_baked
    Then the security trigger response status should be 200
    And the Docker container wud_sec_e2e_watchon_baked should be running image 127.0.0.1:5099/sec-baked:2.0.0
    And the security hook marker file baked-pre.txt should not exist
    And the security hook marker file baked-v2-post.txt should not exist
    When I trigger a watch on the security WUD instance
    Then the security WUD container wud_sec_e2e_watchon_baked should preserve label com.example.safe with value keep-me
    And the security WUD container wud_sec_e2e_watchon_baked should have no wud.* labels

  Scenario: Operator-set pre-update exec hook targeting self executes during container update
    Given the isolated security E2E sandbox is running
    When I trigger Docker update sec for security WUD container wud_sec_e2e_watchon_selfhook
    Then the security trigger response status should be 200
    And the security hook marker file self-pre.txt should contain self-hook-ok
    And the Docker container wud_sec_e2e_watchon_selfhook should be running image 127.0.0.1:5099/sec-clean:2.0.0

  Scenario: Operator-set cross-container pre-update exec hook is blocked by default
    Given the isolated security E2E sandbox is running
    When I trigger Docker update sec for security WUD container wud_sec_e2e_watchon_crosshook
    Then the security trigger response status should be 500
    And the security trigger error message should contain allowcrosscontainerhooks=true
    And the security hook marker file cross-pre.txt should not exist
    And the Docker container wud_sec_e2e_watchon_crosshook should be running image 127.0.0.1:5099/sec-clean:1.0.0

  Scenario: Operator-set exec hook targeting WUD own container is refused even when cross-container hooks are enabled
    Given the isolated security E2E sandbox is running
    When I trigger Docker update cross for security WUD container wud_sec_e2e_watchon_wudtarget
    Then the security trigger response status should be 500
    And the security trigger error message should contain WUD's own container
    And the Docker container wud_sec_e2e_watchon_wudtarget should be running image 127.0.0.1:5099/sec-clean:1.0.0
