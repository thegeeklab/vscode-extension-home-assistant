import * as assert from "assert"
import { TextDocument } from "vscode-languageserver-textdocument"
import { CompletionItem } from "vscode-languageserver-protocol"
import { HomeAssistantLanguageService } from "../../src/language-service/src/haLanguageService.js"
import { createMockLanguageService, MockFileAccessor, MockHaConnection } from "../helpers/mocks.js"
import { findPosition } from "../helpers/positions.js"

function entityItem(label: string): CompletionItem {
  const item = CompletionItem.create(label)
  item.insertText = label
  item.data = { isEntity: true, entityId: label }
  return item
}

suite("Jinja template completion", () => {
  let languageService: HomeAssistantLanguageService

  const entityCompletions: CompletionItem[] = [
    entityItem("sensor.hall_sensor_temperature_mediacabinet_temperature"),
    entityItem("light.dining_room")
  ]

  const labelsOf = (items: CompletionItem[]): string[] => items.map((item) => item.label)

  suiteSetup(async () => {
    const connection = new MockHaConnection({ entityCompletions })
    languageService = await createMockLanguageService(connection, new MockFileAccessor())
  })

  test("suggests entities inside states()", async () => {
    const content = "{{ states('sensor.hall') }}"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, "states('sensor.hall")
    const result = await languageService.onCompletion(document, position)

    assert.ok(
      labelsOf(result.items).includes("sensor.hall_sensor_temperature_mediacabinet_temperature")
    )
    assert.ok(labelsOf(result.items).includes("light.dining_room"))
  })

  test("replaces the partial entity id inside the string", async () => {
    const content = "{{ states('sensor.hall') }}"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, "states('sensor.hall")
    const result = await languageService.onCompletion(document, position)

    const item = result.items.find(
      (c) => c.label === "sensor.hall_sensor_temperature_mediacabinet_temperature"
    )
    assert.ok(item?.textEdit, "should provide a textEdit range")
    assert.strictEqual(
      item.textEdit.newText,
      "sensor.hall_sensor_temperature_mediacabinet_temperature"
    )
  })

  test("suggests Jinja functions in an expression", async () => {
    const content = "{{ sta }}"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, "{{ sta")
    const result = await languageService.onCompletion(document, position)

    assert.ok(labelsOf(result.items).includes("states"))
    assert.ok(labelsOf(result.items).includes("is_state"))
    assert.ok(labelsOf(result.items).includes("median"))
  })

  test("suggests Jinja filters after a pipe", async () => {
    const content = "{{ states('light.dining_room') | }}"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, ") | ")
    const result = await languageService.onCompletion(document, position)

    assert.ok(labelsOf(result.items).includes("lower"))
    assert.ok(labelsOf(result.items).includes("round"))
    assert.ok(labelsOf(result.items).includes("base64_encode"))
  })

  test("suggests Jinja filters after a partial filter name", async () => {
    const content = "{{ 'light.dining_room' | low }}"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, "| low")
    const result = await languageService.onCompletion(document, position)

    assert.ok(labelsOf(result.items).includes("lower"))
    assert.ok(labelsOf(result.items).includes("round"))
  })

  test("suggests entities inside a list argument", async () => {
    const content = "{{ states(['light.a', ]) }}"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, "'light.a', ")
    const result = await languageService.onCompletion(document, position)

    assert.ok(
      labelsOf(result.items).includes("sensor.hall_sensor_temperature_mediacabinet_temperature")
    )
    assert.ok(labelsOf(result.items).includes("light.dining_room"))
  })

  test("suggests Jinja tests after is", async () => {
    const content = "{{ states('light.dining_room') is }}"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, ") is ")
    const result = await languageService.onCompletion(document, position)

    assert.ok(labelsOf(result.items).includes("is_number"))
    assert.ok(labelsOf(result.items).includes("defined"))
  })

  test("suggests entities inside entity_name()", async () => {
    const content = "{{ entity_name('sensor.hall') }}"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, "entity_name('sensor.hall")
    const result = await languageService.onCompletion(document, position)

    assert.ok(
      labelsOf(result.items).includes("sensor.hall_sensor_temperature_mediacabinet_temperature")
    )
  })

  test("works inside a statement block", async () => {
    const content = "{% set t = states('sensor.hall') %}"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, "states('sensor.hall")
    const result = await languageService.onCompletion(document, position)

    assert.ok(
      labelsOf(result.items).includes("sensor.hall_sensor_temperature_mediacabinet_temperature")
    )
  })

  test("detects templates spanning multiple lines", async () => {
    const content = "{% set t =\n  states('sensor.hall') %}"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, "states('sensor.hall")
    const result = await languageService.onCompletion(document, position)

    assert.ok(
      labelsOf(result.items).includes("sensor.hall_sensor_temperature_mediacabinet_temperature")
    )
  })

  test("does not suggest entities for a non-entity argument", async () => {
    const content = "{{ is_state('light.dining_room', 'on') }}"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, ", 'on")
    const result = await languageService.onCompletion(document, position)

    assert.ok(!labelsOf(result.items).includes("light.dining_room"))
  })

  test("does not provide template completions outside a template", async () => {
    const content = "automation:\n  - alias: test\n    entity_id: lig"
    const document = TextDocument.create("file:///template.yaml", "yaml", 1, content)
    const position = findPosition(content, "entity_id: lig")
    const result = await languageService.onCompletion(document, position)

    assert.ok(!labelsOf(result.items).includes("states"))
  })
})
