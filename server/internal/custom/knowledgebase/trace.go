package knowledgebase

// TraceGraph is the on-demand traceability view built from parsed documents.
// It is derived every time from stable IDs and markdown references; no
// registry table or stored metadata exists behind it.
type TraceGraph struct {
	Requirements []TraceRequirement `json:"requirements"`
	Materials    []TraceMaterial    `json:"materials"`
	Knowledge    []TraceKnowledge   `json:"knowledge"`
}

// TraceRequirement is everything reachable from one requirement identifier.
type TraceRequirement struct {
	RequirementID  string   `json:"requirement_id"`
	MaterialIDs    []string `json:"material_ids"`
	KnowledgeIDs   []string `json:"knowledge_ids"`
	StageDocTitles []string `json:"stage_doc_titles"`
}

// TraceMaterial is a material and the knowledge entries that cite it.
type TraceMaterial struct {
	MaterialID               string   `json:"material_id"`
	DocID                    string   `json:"doc_id"`
	DocTitle                 string   `json:"doc_title"`
	RelatedRequirements      []string `json:"related_requirements"`
	ReferencedByKnowledgeIDs []string `json:"referenced_by_knowledge_ids"`
}

// TraceKnowledge is a knowledge entry with both its upstream (material/source)
// and downstream (requirement/stage) links.
type TraceKnowledge struct {
	EntryID                    string   `json:"entry_id"`
	Category                   string   `json:"category"`
	Title                      string   `json:"title"`
	SourceMaterialIDs          []string `json:"source_material_ids"`
	SourceDocIDs               []string `json:"source_doc_ids"`
	RelatedRequirements        []string `json:"related_requirements"`
	ReferencedByStageDocTitles []string `json:"referenced_by_stage_doc_titles"`
}

// BuildTrace derives the bidirectional trace graph from a parsed catalog:
// requirement -> material/knowledge/stage, and material/knowledge -> the
// requirements and downstream documents that cite them.
func BuildTrace(catalog *Catalog) TraceGraph {
	graph := TraceGraph{
		Requirements: []TraceRequirement{},
		Materials:    []TraceMaterial{},
		Knowledge:    []TraceKnowledge{},
	}
	if catalog == nil {
		return graph
	}

	requirementIndex := map[string]int{}
	requirementNode := func(id string) *TraceRequirement {
		if id == "" {
			return nil
		}
		if index, ok := requirementIndex[id]; ok {
			return &graph.Requirements[index]
		}
		requirementIndex[id] = len(graph.Requirements)
		graph.Requirements = append(graph.Requirements, TraceRequirement{
			RequirementID:  id,
			MaterialIDs:    []string{},
			KnowledgeIDs:   []string{},
			StageDocTitles: []string{},
		})
		return &graph.Requirements[len(graph.Requirements)-1]
	}

	materialIndex := map[string]int{}
	materialDocToID := map[string]string{}
	for _, material := range catalog.Materials {
		if material.MaterialID == "" {
			continue
		}
		if _, exists := materialIndex[material.MaterialID]; exists {
			continue
		}
		materialIndex[material.MaterialID] = len(graph.Materials)
		graph.Materials = append(graph.Materials, TraceMaterial{
			MaterialID:               material.MaterialID,
			DocID:                    material.DocID,
			DocTitle:                 material.DocTitle,
			RelatedRequirements:      append([]string{}, material.RelatedRequirements...),
			ReferencedByKnowledgeIDs: []string{},
		})
		if material.DocID != "" {
			materialDocToID[material.DocID] = material.MaterialID
		}
		for _, requirementID := range material.RelatedRequirements {
			if node := requirementNode(requirementID); node != nil {
				node.MaterialIDs = appendUnique(node.MaterialIDs, material.MaterialID)
			}
		}
	}

	knowledgeIndex := map[string]int{}
	knowledgeNode := func(entry KnowledgeEntry, category KnowledgeCategory) *TraceKnowledge {
		if entry.ID == "" {
			return nil
		}
		if index, ok := knowledgeIndex[entry.ID]; ok {
			return &graph.Knowledge[index]
		}
		materialIDs := append([]string{}, entry.SourceMaterialIDs...)
		for _, docID := range entry.SourceDocIDs {
			if materialID, ok := materialDocToID[docID]; ok {
				materialIDs = appendUnique(materialIDs, materialID)
			}
		}
		knowledgeIndex[entry.ID] = len(graph.Knowledge)
		graph.Knowledge = append(graph.Knowledge, TraceKnowledge{
			EntryID:                    entry.ID,
			Category:                   category.Prefix,
			Title:                      entry.Title,
			SourceMaterialIDs:          materialIDs,
			SourceDocIDs:               append([]string{}, entry.SourceDocIDs...),
			RelatedRequirements:        append([]string{}, entry.RelatedRequirements...),
			ReferencedByStageDocTitles: []string{},
		})
		return &graph.Knowledge[len(graph.Knowledge)-1]
	}

	for _, category := range catalog.Knowledge {
		for _, entry := range category.Entries {
			if entry.ID == "" {
				continue
			}
			node := knowledgeNode(entry, category.KnowledgeCategory)
			if node == nil {
				continue
			}
			for _, requirementID := range entry.RelatedRequirements {
				if requirementNode(requirementID) != nil {
					requirementNode(requirementID).KnowledgeIDs = appendUnique(requirementNode(requirementID).KnowledgeIDs, entry.ID)
				}
			}
			for _, materialID := range node.SourceMaterialIDs {
				if index, ok := materialIndex[materialID]; ok {
					graph.Materials[index].ReferencedByKnowledgeIDs = appendUnique(graph.Materials[index].ReferencedByKnowledgeIDs, entry.ID)
				}
			}
		}
	}

	for _, stage := range catalog.StageDocs {
		for _, requirementID := range stage.RelatedRequirements {
			if node := requirementNode(requirementID); node != nil {
				node.StageDocTitles = appendUnique(node.StageDocTitles, stage.DocTitle)
			}
		}
		for _, entryID := range stage.SourceKnowledgeIDs {
			if index, ok := knowledgeIndex[entryID]; ok {
				graph.Knowledge[index].ReferencedByStageDocTitles = appendUnique(graph.Knowledge[index].ReferencedByStageDocTitles, stage.DocTitle)
			}
		}
	}

	return graph
}

func appendUnique(list []string, value string) []string {
	if value == "" {
		return list
	}
	for _, existing := range list {
		if existing == value {
			return list
		}
	}
	return append(list, value)
}
