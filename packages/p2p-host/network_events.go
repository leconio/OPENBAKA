package main

import "time"

func (s *share) noteNetwork(kind string, details map[string]any) {
	event := map[string]any{"at": time.Now().UTC().Format(time.RFC3339Nano), "event": kind}
	for key, value := range details {
		event[key] = value
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.networkEvents = append(s.networkEvents, event)
	if len(s.networkEvents) > 48 {
		s.networkEvents = append([]map[string]any(nil), s.networkEvents[len(s.networkEvents)-48:]...)
	}
}
