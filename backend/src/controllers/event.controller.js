/*
1.createEvent: Admin/setup endpoint that creates an Event and bulk-inserts its Seat documents (e.g., rows/tiers/prices) inside a MongoDB ACID transaction so totalSeats and availableSeats always match the generated seat count.
2.getAllEvents: Lists events (defaulting to status: "ACTIVE" sorted by eventDate to hit your { status: 1, eventDate: 1 } compound index).
3.getEventById: Fetches event metadata plus its full seat map (Seat.find({ eventId }).sort({ seatNumber: 1 })) so the React frontend can render available, locked, and sold seats.
4.updateEventStatus: Transitions an event between DRAFT, ACTIVE, and COMPLETED (useful for opening/closing a flash-sale drop window).
*/